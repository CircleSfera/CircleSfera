import {
  DEFAULT_LIVE_AUDIENCE,
  LIVE_AUDIENCES,
  LIVE_GUESTS_MAX,
  LIVE_TITLE_MAX_LENGTH,
  type LiveAudience,
  type LiveChatMessage,
} from '@circlesfera/shared';
import '@livekit/components-styles';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  CalendarClock,
  Heart,
  HelpCircle,
  Pin,
  Send,
  SwitchCamera,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  CREATE_PRIMARY,
  CREATE_SECONDARY,
} from '../../components/create-post/createStyles';
import CinematicStage from '../../components/live/CinematicStage';
import { LiveCameraPreview } from '../../components/live/LiveCameraPreview';
import LiveGuestChips from '../../components/live/LiveGuestChips';
import {
  LiveCameraMicSwitches,
  LiveCameraTurn,
} from '../../components/live/LiveHostControls';
import {
  LiveCommentLine,
  LiveControl,
  LiveFrame,
  LiveHost,
  LiveSheet,
  LiveStatus,
  liveClock,
} from '../../components/live/LivePieces';
import LivePinnedComment, {
  type PinnedCommentData,
} from '../../components/live/LivePinnedComment';
import LiveQnAPanel, {
  type LiveQuestion,
} from '../../components/live/LiveQnAPanel';
import LiveRecordingChoice from '../../components/live/LiveRecordingChoice';
import LiveScheduleSheet from '../../components/live/LiveScheduleSheet';
import LiveUpcomingLives from '../../components/live/LiveUpcomingLives';
import { MirrorOwnCamera } from '../../components/live/MirrorOwnCamera';
import ConfirmModal from '../../components/modals/ConfirmModal';
import { useStoryCamera } from '../../components/story/capture/useStoryCamera';
import { LIVEKIT_URL } from '../../constants/livekit';
import { useLiveGuests } from '../../hooks/useLiveGuests';
import { apiClient as api } from '../../services/api';
import {
  type LiveRecordingStart,
  liveApi,
  type ScheduledLive,
} from '../../services/live';
import { useAuthStore } from '../../stores/authStore';
import { useSocketStore } from '../../stores/socketStore';
import { apiErrorCode, apiErrorMessage } from '../../utils/apiErrorMessage';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import { formatLiveStart } from '../../utils/liveSchedule';

/** A neutral picture with the person's initials, for someone without one. */
const fallbackAvatar = (username: string) => initialsAvatarUrl(username);

export default function LiveBroadcaster() {
  const { t, i18n } = useTranslation();
  const [token, setToken] = useState('');
  const [streamId, setStreamId] = useState<string | null>(null);
  // Up to three guests: chosen in the setup, invited and taken off on air.
  const liveGuests = useLiveGuests(streamId);
  const [chatMessages, setChatMessages] = useState<LiveChatMessage[]>([]);
  const [messageInput, setMessageInput] = useState('');
  const [hearts, setHearts] = useState<
    { id: string; x: number; emoji: string }[]
  >([]);
  const [guestUsernameInput, setGuestUsernameInput] = useState('');
  const [isInviting, setIsInviting] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  // Who the live is for, chosen before going live.
  const [audience, setAudience] = useState<LiveAudience>(DEFAULT_LIVE_AUDIENCE);
  const [hasStarted, setHasStarted] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isEnded, setIsEnded] = useState(false);
  const [isEnding, setIsEnding] = useState(false);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const profile = useAuthStore((state) => state.profile);
  // The host sees themself before going live; the broadcast takes the
  // camera from the preview when it starts.
  // The camera of the capture screens, the front one first.
  const preview = useStoryCamera({ initialFacing: 'user' });
  // The upcoming live being started, while the server answers.
  const [startingId, setStartingId] = useState<string | null>(null);
  const [endedAfter, setEndedAfter] = useState('00:00');
  // What the summary says, counted on this screen while on air.
  const [peakViewers, setPeakViewers] = useState(0);
  const [commentsCount, setCommentsCount] = useState(0);
  // One sheet at a time: opening one closes the other.
  const [sheet, setSheet] = useState<
    'guests' | 'questions' | 'schedule' | 'upcoming' | null
  >(null);
  const guestFormOpen = sheet === 'guests';
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // Read when the video connection closes, which also happens on purpose
  // when the live ends.
  const endedRef = useRef(false);
  // While the server is asked to end it. Apart from the above: leaving the
  // screen then still asks again, in case this one fails.
  const endingRef = useRef(false);
  // The video connection closed while it was being asked: on purpose if the
  // live did end, and lost if it did not.
  const closedWhileEndingRef = useRef(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [likesCount, setLikesCount] = useState(0);
  const [pinnedComment, setPinnedComment] = useState<PinnedCommentData | null>(
    null,
  );
  const [selectedMessage, setSelectedMessage] =
    useState<LiveChatMessage | null>(null);

  // Phase 2 State
  const isQnAOpen = sheet === 'questions';
  const [questions, setQuestions] = useState<LiveQuestion[]>([]);
  const [highlightedQuestion, setHighlightedQuestion] =
    useState<LiveQuestion | null>(null);

  const navigate = useNavigate();
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hasStarted || !streamId) return;
    return () => {
      // Leaving the screen ends the live, unless it was ended already.
      if (!endedRef.current) {
        api.post('/live/end', { streamId }).catch(() => {});
      }
    };
  }, [hasStarted, streamId]);

  // The live is only shown as ended once the server has ended it: saying so
  // while it is still on air would leave the camera broadcasting unnoticed.
  const handleEndLive = async () => {
    setIsEnding(true);
    // The server closes the video room before it answers: that is no lost
    // connection.
    endingRef.current = true;
    closedWhileEndingRef.current = false;
    try {
      await api.post('/live/end', { streamId });
      endedRef.current = true;
    } catch {
      endingRef.current = false;
      if (closedWhileEndingRef.current) {
        leaveAfterLostConnection();
        return;
      }
      toast.error(t('live.end_failed'));
      setIsEnding(false);
      return;
    }
    endingRef.current = false;
    setConfirmEndOpen(false);
    setIsEnding(false);
    if (startedAt) setEndedAfter(liveClock((Date.now() - startedAt) / 1000));
    setIsEnded(true);
    const socket = useSocketStore.getState().socket;
    if (socket && streamId) {
      socket.emit('live:leave', { streamId });
    }
  };

  // The video connection was lost, or never made: the live is ended on the
  // server before leaving, so it is not left on air, and recorded, with
  // nobody broadcasting. Ending the live closes the connection on purpose.
  // It names its own live: when the host starts another on a second device,
  // this one is the one that ended.
  const leaveAfterLostConnection = () => {
    if (endedRef.current) return;
    if (endingRef.current) {
      closedWhileEndingRef.current = true;
      return;
    }
    endedRef.current = true;
    api.post('/live/end', { streamId }).catch(() => {});
    toast.error(t('live.connection_lost'));
    navigate(-1);
  };

  // The title as it is used: the one written, or the default one.
  const liveTitle = titleInput.trim() || t('live.default_title');

  // Before going live: whether lives are full now, and whether this
  // live would be recorded. Asked again while the host gets ready; the start
  // checks again on the server.
  const capacity = useQuery({
    queryKey: ['live', 'capacity'],
    queryFn: liveApi.getCapacity,
    enabled: !hasStarted,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    // One small answer, kept: the setup opened again shows the last one
    // while it asks again, and leaving the screen leaves no timer behind.
    gcTime: Number.POSITIVE_INFINITY,
  });
  // When the last ask failed, an older answer is not trusted: nothing is
  // said and Go live is offered, the start deciding on the server.
  const known = capacity.isError ? undefined : capacity.data;
  const livesFull = known?.livesFull === true;
  // A practice is never recorded: nothing to say about it.
  const notRecorded = known?.recording === 'FULL' && audience !== 'PRACTICE';

  // Goes live with what the setup says, or from an upcoming live, which
  // brings its own title and audience.
  const goLive = async (
    body:
      | { title: string; audience: LiveAudience }
      | { scheduledLiveId: string },
  ) => {
    setIsStarting(true);
    try {
      const res: any = await api.post('/live/start', body);
      setToken(res.data.token);
      setStreamId(res.data.stream.id);
      preview.stop();
      setSheet(null);
      setHasStarted(true);
      setStartedAt(Date.now());
      // The recorder filled up, or was full: the live goes on, unrecorded,
      // and the host is told so on air.
      if (
        (res.data.recording as LiveRecordingStart | undefined) ===
        'SKIPPED_LIMIT'
      ) {
        toast(t('live.capacity.not_recorded_started'));
      }
    } catch (error) {
      toast.error(apiErrorMessage(error, t, 'live.start_failed'));
      setIsStarting(false);
      setStartingId(null);
      // Lives filled up since the screen asked: it says so until there is room.
      if (apiErrorCode(error) === 'LIVES_FULL') void capacity.refetch();
    }
  };

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    void goLive({ title: liveTitle, audience });
  };

  const handleStartScheduled = (live: ScheduledLive) => {
    setStartingId(live.id);
    void goLive({ scheduledLiveId: live.id });
  };

  // Scheduling closes the setup and says when the live will be.
  const handleScheduled = (live: ScheduledLive) => {
    setSheet(null);
    toast.success(
      t('live.schedule.scheduled_toast', {
        when: formatLiveStart(live.startsAt, i18n.language),
      }),
    );
    preview.stop();
    navigate(-1);
  };

  // A comment deleted leaves nothing behind: not its line, nor the pinned
  // one, nor the sheet open on it.
  const deletedComments = useRef(new Set<string>());
  const takeOffComment = useCallback((commentId: string) => {
    deletedComments.current.add(commentId);
    setChatMessages((prev) => prev.filter((m) => m.id !== commentId));
    setPinnedComment((prev) => (prev?.commentId === commentId ? null : prev));
    setSelectedMessage((prev) => (prev?.id === commentId ? null : prev));
  }, []);

  useEffect(() => {
    if (!streamId) return;

    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    // A new connection is outside the room: it joins again, or what it
    // sends to the live would be dropped.
    const join = () => socket.emit('live:join', { streamId });
    join();
    socket.on('connect', join);

    socket.on('live:chat_message', (msg: LiveChatMessage) => {
      setChatMessages((prev) => [...prev.slice(-49), msg]);
      setCommentsCount((count) => count + 1);
      setTimeout(
        () => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }),
        100,
      );
    });

    // The number is of the people watching: the host is not among them. One
    // of another live, as one just left, is not for this screen.
    socket.on(
      'live:viewer_count_update',
      (data: { streamId?: string; viewerCount: number }) => {
        if ((data?.streamId ?? streamId) !== streamId) return;
        if (typeof data?.viewerCount === 'number') {
          setViewerCount(data.viewerCount);
          setPeakViewers((peak) => Math.max(peak, data.viewerCount));
        }
      },
    );

    // A pin may arrive after its comment was deleted: it is not shown again.
    socket.on('live:comment_pinned', (data: PinnedCommentData) => {
      if (!deletedComments.current.has(data?.commentId)) setPinnedComment(data);
    });

    socket.on('live:comment_unpinned', () => {
      setPinnedComment(null);
    });

    // Also taken off from another screen of the host.
    socket.on('live:comment_deleted', (data?: { commentId?: string }) => {
      if (data?.commentId) takeOffComment(data.commentId);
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

    // Viewers send every reaction, hearts included, as a reaction; a heart
    // of the host comes as a heart. Both float, and the hearts are counted.
    // Each floats for two seconds; leaving the live cancels what is left.
    const floating = new Set<ReturnType<typeof setTimeout>>();
    const showReaction = (emoji: string) => {
      if (emoji === '❤️') setLikesCount((prev) => prev + 1);
      const id = Math.random().toString(36).substring(2, 9);
      const x = Math.random() * 40 - 20;
      setHearts((prev) => [...prev, { id, x, emoji }]);
      const timer = setTimeout(() => {
        floating.delete(timer);
        setHearts((prev) => prev.filter((h) => h.id !== id));
      }, 2000);
      floating.add(timer);
    };

    socket.on('live:heart_received', (data?: { reaction?: string }) => {
      showReaction(data?.reaction || '❤️');
    });

    socket.on('live:reaction_received', (data?: { reaction?: string }) => {
      showReaction(data?.reaction || '🔥');
    });

    return () => {
      socket.emit('live:leave', { streamId });
      socket.off('connect', join);
      socket.off('live:chat_message');
      socket.off('live:viewer_count_update');
      socket.off('live:comment_pinned');
      socket.off('live:comment_unpinned');
      socket.off('live:comment_deleted');
      socket.off('live:heart_received');
      socket.off('live:reaction_received');
      socket.off('live:question_asked');
      socket.off('live:question_highlighted');
      socket.off('live:question_cleared');
      for (const timer of floating) clearTimeout(timer);
    };
  }, [streamId, takeOffComment]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || !streamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:chat', { streamId, message: messageInput });
    setMessageInput('');
  };

  const handleInviteGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    const username = guestUsernameInput.trim().replace(/^@/, '');
    if (!username) return;
    setIsInviting(true);
    const error = await liveGuests.invite(username);
    setIsInviting(false);
    if (error) {
      toast.error(t(`live.guests.error.${error}`, { username }));
      return;
    }
    setGuestUsernameInput('');
    setSheet(null);
  };

  const handleRemoveGuest = async (profileId: string) => {
    if (!(await liveGuests.remove(profileId))) {
      toast.error(t('live.guests.remove_failed'));
    }
  };

  // Who is who on the stage: the video room knows each by Profile id.
  const stageNames: Record<string, string> = Object.fromEntries([
    ...(profile ? [[profile.id, profile.username]] : []),
    ...liveGuests.guests.map((guest) => [guest.profileId, guest.username]),
  ]);

  // Inviting a guest: the same sheet before the live and on air.
  const guestSheet = (
    <LiveSheet
      isOpen={guestFormOpen && !liveGuests.full}
      onClose={() => setSheet(null)}
      title={t('live.guests.sheet_title')}
      icon={<UserPlus size={20} className="shrink-0" aria-hidden />}
    >
      <p className="mb-3 text-sm text-white/70">
        {t('live.guests.sheet_hint', { max: LIVE_GUESTS_MAX })}
      </p>
      <form onSubmit={handleInviteGuest} className="flex items-center gap-2">
        <input
          type="text"
          aria-label={t('live.cohost_input_label')}
          placeholder={t('live.cohost_input_placeholder')}
          value={guestUsernameInput}
          onChange={(e) => setGuestUsernameInput(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          className="min-h-12 min-w-0 flex-1 rounded-full border border-white/15 bg-white/10 px-4 text-base text-white placeholder-white/50 outline-none focus:border-white/40"
        />
        <LiveControl
          type="submit"
          tone="brand"
          label={t('live.cohost_invite_send')}
          disabled={isInviting || !guestUsernameInput.trim()}
        >
          <Send size={18} aria-hidden />
        </LiveControl>
      </form>
    </LiveSheet>
  );

  const handleDoubleTap = (e: React.MouseEvent) => {
    if (!streamId) return;
    // Two quick presses on a control are two uses of that control.
    if (
      (e.target as HTMLElement).closest(
        'button, input, textarea, a, [role="dialog"]',
      )
    ) {
      return;
    }
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:heart', { streamId });
  };

  const handlePinMessage = () => {
    if (!selectedMessage || !streamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:pin_comment', {
      streamId,
      commentId: selectedMessage.id,
      message: selectedMessage.message,
      username: selectedMessage.profile.username,
      avatar: selectedMessage.profile.avatar,
    });
    setSelectedMessage(null);
  };

  const handleUnpinMessage = () => {
    if (!streamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:unpin_comment', { streamId });
    setSelectedMessage(null);
  };

  const handleDeleteMessage = () => {
    if (!selectedMessage || !streamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    // The server takes it off every screen; the host's does not wait for it.
    socket.emit('live:delete_comment', {
      streamId,
      commentId: selectedMessage.id,
    });
    takeOffComment(selectedMessage.id);
  };

  const handleHighlightQuestion = (q: LiveQuestion) => {
    const socket = useSocketStore.getState().socket;
    if (socket && streamId) {
      socket.emit('live:highlight_question', {
        streamId,
        questionId: q.id,
        question: q.question,
        username: q.username,
        avatar: q.avatar,
      });
    }
    setSheet(null);
  };

  const handleClearHighlightQuestion = () => {
    const socket = useSocketStore.getState().socket;
    if (socket && streamId) {
      socket.emit('live:clear_question', { streamId });
    }
    setSheet(null);
  };

  if (!hasStarted || token === '') {
    return (
      <LiveFrame
        video={
          <LiveCameraPreview
            videoRef={preview.videoRef}
            state={preview.state}
            facing={preview.facing}
          />
        }
      >
        {/* Top band: what this screen is, and the way out. */}
        <div
          data-testid="live-top-band"
          className="pointer-events-none absolute inset-x-(--live-side) top-(--live-top) z-50 flex items-start justify-between gap-2 [&>*]:pointer-events-auto"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <LiveHost
              username={profile?.username ?? ''}
              avatar={profile?.avatar}
            />
            <h1 className="sr-only">{t('live.setup_title')}</h1>
          </div>
          <div className="flex shrink-0 flex-col gap-2.5">
            <LiveControl label={t('common.close')} onClick={() => navigate(-1)}>
              <X className="h-5 w-5" aria-hidden />
            </LiveControl>
            <LiveControl
              label={t('live.turn_camera')}
              onClick={preview.switchCamera}
              disabled={preview.state !== 'on'}
            >
              <SwitchCamera className="h-5 w-5" aria-hidden />
            </LiveControl>
          </div>
        </div>

        {/* Bottom band: the title, and going live. */}
        <form
          onSubmit={handleStart}
          className="pointer-events-auto absolute inset-x-0 bottom-0 z-40 flex flex-col gap-3 px-(--live-side) pb-(--live-bottom)"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <LiveGuestChips
              guests={liveGuests.queued}
              onRemove={(id) => void handleRemoveGuest(id)}
            />
            {!liveGuests.full ? (
              <button
                type="button"
                onClick={() => setSheet('guests')}
                aria-expanded={guestFormOpen}
                className="live-glass flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-white hover:bg-white/15"
              >
                <UserPlus size={18} aria-hidden />
                {t('live.guests.invite')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setSheet('schedule')}
              aria-expanded={sheet === 'schedule'}
              className="live-glass flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-white hover:bg-white/15"
            >
              <CalendarClock size={18} aria-hidden />
              {t('live.schedule.tool')}
            </button>
          </div>
          <input
            type="text"
            aria-label={t('live.title_label')}
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder={t('live.title_placeholder')}
            maxLength={LIVE_TITLE_MAX_LENGTH}
            className="live-glass min-h-12 rounded-full px-4 text-base text-white placeholder-white/60 outline-none focus:border-white/40"
          />
          <fieldset className="m-0 flex min-w-0 gap-2 border-0 p-0">
            <legend className="sr-only">{t('live.audience.label')}</legend>
            {LIVE_AUDIENCES.map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={audience === choice}
                onClick={() => setAudience(choice)}
                // The glass sets its own background, so the chosen one is
                // drawn without it.
                className={`min-h-11 flex-1 whitespace-nowrap rounded-full px-3 text-sm font-semibold transition-colors ${
                  audience === choice
                    ? 'bg-white text-black'
                    : 'live-glass text-white hover:bg-white/15'
                }`}
              >
                {t(`live.audience.${choice}`)}
              </button>
            ))}
          </fieldset>
          <p className="px-1 text-center text-xs text-white/70">
            {t(`live.audience.hint_${audience}`)} {t('live.setup_hint')}
          </p>
          {livesFull || notRecorded ? (
            <p
              role="status"
              className="live-glass flex items-start gap-2 rounded-2xl px-4 py-3 text-sm text-white"
            >
              <AlertTriangle
                size={18}
                className="mt-0.5 shrink-0 text-amber-300"
                aria-hidden
              />
              {livesFull
                ? t('live.capacity.full')
                : t('live.capacity.not_recorded')}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={isStarting || livesFull}
            className={CREATE_PRIMARY}
          >
            {isStarting ? t('live.starting') : t('live.start_button')}
          </button>
        </form>
        {guestSheet}
        <LiveScheduleSheet
          isOpen={sheet === 'schedule'}
          onClose={() => setSheet(null)}
          title={liveTitle}
          audience={audience}
          onScheduled={handleScheduled}
        />
        {/* The host's upcoming lives, each of which can go live from here. */}
        <LiveUpcomingLives
          profileId={profile?.id}
          isOpen={sheet === 'upcoming'}
          onOpen={() => setSheet('upcoming')}
          onClose={() => setSheet(null)}
          onStart={handleStartScheduled}
          startingId={startingId}
        />
      </LiveFrame>
    );
  }

  if (isEnded) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-4 text-white">
        <div className="flex w-full max-w-sm flex-col items-center gap-6">
          <div className="text-center">
            <h1 className="mb-2 text-2xl font-semibold">
              {t('live.ended_title')}
            </h1>
            <p className="text-sm text-white/60">{t('live.ended_summary')}</p>
          </div>
          <ul className="grid w-full grid-cols-2 gap-2 text-center sm:grid-cols-3">
            {[
              [t('live.duration'), endedAfter],
              [t('live.viewers_peak'), String(peakViewers)],
              [t('live.likes'), String(likesCount)],
              [t('live.comments'), String(commentsCount)],
            ].map(([label, value]) => (
              <li
                key={label}
                className="rounded-2xl border border-white/10 bg-white/5 px-2 py-4"
              >
                <span className="block text-xl font-semibold tabular-nums">
                  {value}
                </span>
                <span className="mt-1 block text-xs text-white/60">
                  {label}
                </span>
              </li>
            ))}
          </ul>
          {streamId && <LiveRecordingChoice streamId={streamId} />}
          <button
            type="button"
            onClick={() => navigate(-1)}
            className={`button-alone ${CREATE_SECONDARY}`}
          >
            {t('live.close_summary')}
          </button>
        </div>
      </div>
    );
  }

  const serverUrl = LIVEKIT_URL;

  return (
    <>
      {/* A double tap anywhere sends a heart. It is not a button: it holds
          every control of the screen, and the reactions have their own. */}
      {/* The room holds the whole screen: the host's switches, anywhere on
          it, need the connection. It draws no box of its own. */}
      <LiveKitRoom
        video={true}
        audio={true}
        token={token}
        serverUrl={serverUrl}
        data-lk-theme="default"
        className="contents"
        onDisconnected={leaveAfterLostConnection}
        // A connection that cannot be made at all is told here, and may
        // never be told as a disconnection.
        onError={leaveAfterLostConnection}
      >
        <LiveFrame
          onDoubleClick={handleDoubleTap}
          video={
            <>
              <CinematicStage isBroadcaster={true} names={stageNames} />
              <MirrorOwnCamera />
              <RoomAudioRenderer />
            </>
          }
        >
          {/* Top band: whose broadcast it is and what it is doing; the way
            out on the right, with the host's own picture and sound under it. */}
          <div
            data-testid="live-top-band"
            className="pointer-events-none absolute inset-x-(--live-side) top-(--live-top) z-50 flex items-start justify-between gap-2 [&>*]:pointer-events-auto"
          >
            <div className="flex min-w-0 flex-col items-start gap-2 pt-1.5">
              {/* One line, as Instagram's: who, the live mark and the
                  viewers. */}
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <LiveHost
                  username={profile?.username ?? ''}
                  avatar={profile?.avatar}
                />
                <LiveStatus startedAt={startedAt} viewers={viewerCount} />
              </div>
              <LiveGuestChips
                guests={liveGuests.guests}
                onRemove={(id) => void handleRemoveGuest(id)}
              />
            </div>
            {/* The way out, and under it the host's own camera and sound. */}
            <div className="flex shrink-0 flex-col items-center gap-1">
              <LiveControl
                label={t('live.end_stream')}
                onClick={() => setConfirmEndOpen(true)}
              >
                <X className="h-7 w-7" aria-hidden />
              </LiveControl>
              <LiveCameraTurn />
              <LiveCameraMicSwitches />
            </div>
          </div>

          {/* The question the host put on the video */}
          {highlightedQuestion && (
            <div className="absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 z-40 w-[80%] max-w-sm pointer-events-none">
              <div className="bg-white p-4 rounded-3xl shadow-[0_10px_40px_rgba(0,0,0,0.5)] border border-neutral-100 animate-in zoom-in duration-300">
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
                    <span className="block text-xs font-bold text-neutral-800">
                      {highlightedQuestion.username}
                    </span>
                    <span className="block text-xs text-brand-secondary font-bold uppercase tracking-widest">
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

          {/* Floating Hearts */}
          <div className="pointer-events-none absolute right-(--live-side) top-(--live-top) bottom-[calc(var(--live-bottom)+4rem)] flex w-16 flex-col-reverse items-center justify-start overflow-hidden pb-4 z-40">
            {hearts.map((heart) => (
              <div
                key={heart.id}
                className="animate-float-up absolute bottom-0 opacity-0"
                style={{ transform: `translateX(${heart.x}px)` }}
              >
                {heart.emoji === '❤️' ? (
                  <Heart className="h-7 w-7 fill-brand-secondary text-brand-secondary drop-shadow-[0_0_8px_rgba(239,68,68,0.8)]" />
                ) : (
                  <span className="text-2xl">{heart.emoji}</span>
                )}
              </div>
            ))}
          </div>

          {/* Bottom band: the comments and what the host writes. */}
          <div
            data-testid="live-bottom-band"
            className="pointer-events-auto absolute inset-x-0 bottom-0 z-40 flex flex-col justify-end px-(--live-side) pt-3 pb-(--live-bottom)"
          >
            <LivePinnedComment
              pinnedComment={pinnedComment}
              canUnpin
              onUnpin={handleUnpinMessage}
            />

            <div className="relative mb-2 max-h-[30vh] space-y-0.5 overflow-y-auto no-scrollbar pt-6 mask-[linear-gradient(to_bottom,transparent,black_20%)]">
              {chatMessages.map((msg) => (
                // The whole line answers the tap: the host pins or removes it.
                <button
                  type="button"
                  key={msg.id}
                  onClick={() =>
                    setSelectedMessage(
                      selectedMessage?.id === msg.id ? null : msg,
                    )
                  }
                  aria-pressed={selectedMessage?.id === msg.id}
                  className={`flex min-h-11 max-w-[85%] items-center rounded-xl px-1 ${
                    selectedMessage?.id === msg.id ? 'bg-white/15' : ''
                  }`}
                >
                  <LiveCommentLine
                    username={msg.profile.username}
                    avatar={msg.profile.avatar}
                    message={msg.message}
                  />
                </button>
              ))}
              <div ref={chatEndRef} />
            </div>

            {/* The field first, then what the host can do. While something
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
                    label={
                      questions.length > 0
                        ? t('live.qna.open_with_count', {
                            count: questions.length,
                          })
                        : t('live.qna.title')
                    }
                    onClick={() => setSheet('questions')}
                  >
                    <HelpCircle className="h-6 w-6" aria-hidden />
                    {questions.length > 0 && (
                      <span
                        className="absolute top-0 right-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-secondary px-1 text-xs font-bold"
                        aria-hidden
                      >
                        {questions.length}
                      </span>
                    )}
                  </LiveControl>
                  {!liveGuests.full && (
                    <LiveControl
                      label={t('live.guests.invite')}
                      aria-expanded={guestFormOpen}
                      onClick={() => setSheet('guests')}
                    >
                      <UserPlus className="h-6 w-6" aria-hidden />
                    </LiveControl>
                  )}
                </>
              )}
            </form>
          </div>

          {/* One sheet at a time. */}
          {guestSheet}
          {/* What the host does with a comment: the same sheet as the rest. */}
          <LiveSheet
            isOpen={!!selectedMessage}
            onClose={() => setSelectedMessage(null)}
            title={selectedMessage?.profile.username ?? ''}
          >
            <p className="mb-3 text-sm text-white/80 wrap-break-word">
              {selectedMessage?.message}
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handlePinMessage}
                className="flex min-h-12 items-center gap-3 rounded-2xl bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/15"
              >
                <Pin size={18} aria-hidden /> {t('live.pin')}
              </button>
              <button
                type="button"
                onClick={handleDeleteMessage}
                className="flex min-h-12 items-center gap-3 rounded-2xl bg-white/10 px-4 text-sm font-semibold text-red-300 hover:bg-white/15"
              >
                <Trash2 size={18} aria-hidden /> {t('live.delete_comment')}
              </button>
            </div>
          </LiveSheet>
          <LiveQnAPanel
            isOpen={isQnAOpen}
            onClose={() => setSheet(null)}
            isHost={true}
            questions={questions}
            hasHighlight={!!highlightedQuestion}
            onHighlightQuestion={handleHighlightQuestion}
            onClearHighlight={handleClearHighlightQuestion}
          />
        </LiveFrame>
      </LiveKitRoom>

      <ConfirmModal
        isOpen={confirmEndOpen}
        onClose={() => setConfirmEndOpen(false)}
        onConfirm={handleEndLive}
        title={t('live.end_confirm_title')}
        message={t('live.end_confirm_message')}
        confirmText={t('live.end_stream')}
        cancelText={t('live.end_confirm_keep')}
        isLoading={isEnding}
      />
      <style>{`
        .animate-float-up {
          animation: floatUp 2s ease-in forwards;
        }
        @keyframes floatUp {
          0% { transform: translateY(0) scale(0.5); opacity: 0; }
          20% { transform: translateY(-20px) scale(1.2); opacity: 1; }
          100% { transform: translateY(-150px) scale(1); opacity: 0; }
        }
      `}</style>
    </>
  );
}
