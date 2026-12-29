import { AnimatePresence } from 'framer-motion';
import React from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { probeVideoDuration } from '../constants/uploadLimits';
import { stepOffBackGuard, useBackGuard } from '../hooks/useBackGuard';
import { useCloseFriendsList } from '../hooks/useCloseFriendsList';
import { type MediaFile, useCreatePost } from '../hooks/useCreatePost';
import { useLeaveGuard, useUnloadGuard } from '../hooks/useLeaveGuard';
import { useStoriesPlus } from '../hooks/useStoriesPlus';
import { useWideScreen } from '../hooks/useWideScreen';
import { hasDeviceGallery } from '../utils/photoLibrary';
import SEO from './common/SEO';
import CaptionStep from './create-post/CaptionStep';
import ComposerChrome from './create-post/ComposerChrome';
import { ComposerProvider } from './create-post/ComposerContext';
import { CREATE_FULL_SCREEN } from './create-post/createStyles';
import EditorOverlayManager from './create-post/EditorOverlayManager';
import EditStep from './create-post/EditStep';
import FrameAssemblyProgress from './create-post/FrameAssemblyProgress';
import FrameClipsEditor, {
  type FramePainting,
} from './create-post/FrameClipsEditor';
import {
  assembleFrame,
  type FrameAssemblyStep,
} from './create-post/frameAssembly';
import { readFrameAudio } from './create-post/frameAudioStart';
import {
  clipsLength,
  type FrameClip,
  sameClips,
  wholeClips,
} from './create-post/frameClips';
import { frameLookOf } from './create-post/frameLook';
import Header from './create-post/Header';
import { hasPostWork } from './create-post/postWork';
import ShareProgress from './create-post/ShareProgress';
import StepAnimationWrapper from './create-post/StepAnimationWrapper.tsx';
import StoryControlsBar from './create-post/StoryControlsBar';
import SubScreenRouter from './create-post/SubScreenRouter';
import UploadStep from './create-post/UploadStep';
import ConfirmModal from './modals/ConfirmModal';
import type { PhotoEditorTab } from './photo-editor/photoEditor.types';
import StoryCapture from './story/capture/StoryCapture';
import { pictureFile, readStoryStart } from './story/storyStart';

const STEP_ORDER = ['upload', 'edit', 'caption'] as const;

export default function ContentComposerPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get('mode');
  // Explicit entry from CreateBottomSheet locks mode switcher
  const modeLockedFromEntry =
    modeParam === 'post' ||
    modeParam === 'story' ||
    modeParam === 'frame' ||
    modeParam === 'circle';

  const [stepDirection, setStepDirection] = React.useState(1);
  const [showStoryComposer, setShowStoryComposer] = React.useState(false);
  // Creating starts on the camera; the gallery opens over it.
  const [showPicker, setShowPicker] = React.useState(false);
  // The gallery opened by itself because there is no camera: back leaves.
  const [pickerIsStart, setPickerIsStart] = React.useState(false);
  // On a computer a post or a Frame starts on the gallery, as on the web
  // version of other apps; the camera is a button of the upload step there.
  const wideScreen = useWideScreen();
  // Live mode of the camera, before going on to start the live.
  const [liveMode, setLiveMode] = React.useState(false);
  // The tab the photo editor opens on, chosen from the tools of the edit step.
  const [editorTab, setEditorTab] = React.useState<PhotoEditorTab | undefined>(
    undefined,
  );
  const [clipWindowMs, setClipWindowMs] = React.useState(15_000);
  // A Frame recorded in clips: the clips and what is painted over them, kept
  // to go back to them from the caption.
  const [frameDraft, setFrameDraft] = React.useState<{
    clips: FrameClip[];
    painting: FramePainting;
  } | null>(null);
  const [clipsEditorOpen, setClipsEditorOpen] = React.useState(false);
  const [assembly, setAssembly] = React.useState<FrameAssemblyStep | null>(
    null,
  );
  // Each putting together has its number, and a way to stop it: one
  // cancelled sends and waits no more, and its answer goes unheard.
  const assemblyRun = React.useRef(0);
  const assemblyAbort = React.useRef<AbortController | null>(null);
  // The Frame last put together, with what it was made of: gone back to its
  // clips and on again with nothing changed, it is not made twice.
  const assembled = React.useRef<{
    clips: FrameClip[];
    painting: FramePainting;
    media: MediaFile;
  } | null>(null);
  // Whether the camera holds clips, or is recording.
  const [cameraHolds, setCameraHolds] = React.useState(false);
  // What is asked before losing the clips or the post, or before giving up on
  // putting a Frame together; `leave` is where the person was going, when it
  // is elsewhere.
  const [question, setQuestion] = React.useState<{
    ask: 'clips' | 'post' | 'stop';
    leave?: () => void;
  } | null>(null);
  // Told to leave: nothing more is asked on the way out.
  const [leaving, setLeaving] = React.useState(false);
  // In the iOS app, how "Next" continues from the gallery of the upload step.
  const [galleryNext, setGalleryNext] = React.useState<(() => void) | null>(
    null,
  );
  const onGalleryNextChange = React.useCallback(
    (proceed: (() => void) | null) => setGalleryNext(() => proceed),
    [],
  );

  const composer = useCreatePost();
  const {
    mode,
    setMode,
    postShape,
    setPostShape,
    step,
    setStep,
    subScreen,
    setSubScreen,
    mediaFiles,
    currentEditIndex,
    setCurrentEditIndex,
    showFrameTrim,
    showDiscardConfirm,
    setShowDiscardConfirm,
    confirmDiscard,
    caption,
    setCaption,
    location,
    coverTimeMs,
    coverImage,
    selectedAudio,
    setSelectedAudio,
    setAudioStartMs,
    isCloseFriendsOnly,
    storyHours,
    setStoryHours,
    setIsCloseFriendsOnly,
    fileInputRef,
    handleFileSelect,
    handleRemoveFile,
    handleMoveFile,
    handleQuickFilter,
    handleSubmit,
    reset,
    isComposed,
    setIsComposed,
    interactiveDraft,
    isPending,
    shareStep,
    isAddingFiles,
    setMediaFiles,
    takeAssembledFrame,
  } = composer;

  const isStoryMode = mode === 'STORY';
  const galleryFirst = wideScreen && !isStoryMode;

  // A story started from another (an answer shared, a mention added to one's
  // own story) opens the editor with what it starts from. The route forgets
  // it, so going back here starts afresh.
  const routerLocation = useLocation();
  const navigate = useNavigate();
  const [isStarting, setIsStarting] = React.useState(() =>
    Boolean(readStoryStart(routerLocation.state)),
  );
  const startedRef = React.useRef(false);
  // "Use this audio": a new Frame opens with the song chosen.
  React.useEffect(() => {
    const audio = readFrameAudio(routerLocation.state);
    if (!audio) return;
    navigate(`${routerLocation.pathname}${routerLocation.search}`, {
      replace: true,
      state: null,
    });
    composer.setSelectedAudio(audio);
  }, [routerLocation, navigate, composer.setSelectedAudio]);
  const { setStoryElements, setOriginalStoryMedia, setStoryBgStyle } = composer;
  React.useEffect(() => {
    const start = readStoryStart(routerLocation.state);
    if (!start || startedRef.current) return;
    startedRef.current = true;
    navigate(`${routerLocation.pathname}${routerLocation.search}`, {
      replace: true,
      state: null,
    });
    void (async () => {
      setStoryElements(start.elements);
      if (start.backgroundUrl) {
        try {
          const file = await pictureFile(start.backgroundUrl);
          setOriginalStoryMedia({
            file,
            url: URL.createObjectURL(file),
            type: 'image',
          });
          setStoryBgStyle('');
        } catch {
          toast.error(t('story.start_picture_error'));
        }
      }
      setShowStoryComposer(true);
      setIsStarting(false);
    })();
  }, [
    routerLocation,
    navigate,
    setStoryElements,
    setOriginalStoryMedia,
    setStoryBgStyle,
    t,
  ]);

  const { closeFriendsCount } = useCloseFriendsList(isStoryMode);
  const storiesPlus = useStoriesPlus(isStoryMode);

  React.useEffect(() => {
    let cancelled = false;

    const resolveClipWindow = async () => {
      const video = mediaFiles.find((m) => m.type === 'video');
      if (
        video?.videoData &&
        video.videoData.endTime > video.videoData.startTime
      ) {
        const ms = Math.round(
          (video.videoData.endTime - video.videoData.startTime) * 1000,
        );
        if (!cancelled) setClipWindowMs(Math.max(1000, ms));
        return;
      }
      if (video?.file) {
        try {
          const durationSec = await probeVideoDuration(video.file);
          if (!cancelled) {
            setClipWindowMs(Math.max(1000, Math.round(durationSec * 1000)));
          }
          return;
        } catch {
          // fall through to mode defaults
        }
      }
      if (!cancelled) {
        setClipWindowMs(mode === 'STORY' ? 5000 : 15_000);
      }
    };

    void resolveClipWindow();
    return () => {
      cancelled = true;
    };
  }, [mediaFiles, mode]);

  const handleManageCloseFriends = () => {
    setSubScreen('close_friends');
  };

  const prevStepRef = React.useRef(step);
  React.useEffect(() => {
    const prevIdx = STEP_ORDER.indexOf(prevStepRef.current);
    const currIdx = STEP_ORDER.indexOf(step);
    setStepDirection(currIdx >= prevIdx ? 1 : -1);
    prevStepRef.current = step;
  }, [step]);

  React.useEffect(() => {
    if (
      isStoryMode &&
      step === 'edit' &&
      mediaFiles.length > 0 &&
      !isComposed
    ) {
      // A photo or a video: both open in the story editor.
      setShowStoryComposer(true);
    }
  }, [isStoryMode, step, mediaFiles, isComposed]);

  React.useEffect(() => {
    if (step === 'upload') setIsComposed(false);
  }, [step, setIsComposed]);

  const headerTitle =
    mode === 'STORY'
      ? t('createPost.header.add_to_story')
      : mode === 'FRAME'
        ? t('createPost.header.new_frame')
        : t('createPost.header.new_post');

  const documentTitle =
    mode === 'STORY'
      ? t('createPost.seo.story')
      : mode === 'FRAME'
        ? t('createPost.seo.frame')
        : t('createPost.seo.post');

  const nextLabel = (() => {
    if (step === 'caption' || (isStoryMode && step === 'edit')) {
      return isPending ? null : t('createPost.header.share');
    }
    return t('createPost.header.next');
  })();

  const handleNext = () => {
    if (step === 'upload') {
      galleryNext?.();
    } else if (step === 'edit') {
      if (isStoryMode) handleSubmit();
      else setStep('caption');
    } else if (step === 'caption') {
      handleSubmit();
    }
  };

  const editorOverlay = (
    <EditorOverlayManager
      showStoryComposer={showStoryComposer}
      setShowStoryComposer={setShowStoryComposer}
      initialEditorTab={editorTab}
    />
  );

  const putFrameTogether = async (
    clips: FrameClip[],
    painting: FramePainting,
  ) => {
    const run = ++assemblyRun.current;
    const current = () => run === assemblyRun.current;
    assemblyAbort.current?.abort();
    const controller = new AbortController();
    assemblyAbort.current = controller;
    setFrameDraft({ clips, painting });
    setClipsEditorOpen(false);
    setAssembly({ kind: 'uploading', done: 0, total: clips.length });
    try {
      const frame = await assembleFrame(
        clips,
        {
          layer: painting.layer,
          look: painting.filter
            ? frameLookOf(painting.filter.filterClass, painting.filter.strength)
            : undefined,
        },
        (step) => {
          if (current()) setAssembly(step);
        },
        undefined,
        controller.signal,
      );
      if (!current()) return;
      takeAssembledFrame({
        ...frame,
        durationSec: clipsLength(clips) / 1000,
      });
    } catch {
      if (!current()) return;
      toast.error(t('frames.assembly.failed'));
      setClipsEditorOpen(true);
    } finally {
      if (current()) {
        setAssembly(null);
        setQuestion((asked) => (asked?.ask === 'stop' ? null : asked));
      }
    }
  };

  /** Stops putting the Frame together: nothing more is sent or waited for. */
  const stopAssembly = () => {
    assemblyRun.current++;
    assemblyAbort.current?.abort();
    setAssembly(null);
  };

  /** From the caption or the putting together, back to the clips as they were. */
  const backToClips = () => {
    stopAssembly();
    if (onCaptionOfClips && frameDraft) {
      assembled.current = { ...frameDraft, media: mediaFiles[0] };
    }
    setMediaFiles([]);
    setStep('upload');
    setClipsEditorOpen(true);
  };

  // A Frame recorded in clips is nowhere else until it is shared: back goes a
  // step at a time and asks before the clips are lost, and so does leaving
  // for another screen.
  const onCaptionOfClips =
    step === 'caption' &&
    frameDraft !== null &&
    Boolean(mediaFiles[0]?.assembledFrame);

  /** On from the clips: to be put together, or to the Frame they already are. */
  const goOnWithClips = (clips: FrameClip[], painting: FramePainting) => {
    const made = assembled.current;
    if (
      !made ||
      !sameClips(made.clips, clips) ||
      made.painting.layer !== painting.layer ||
      JSON.stringify(made.painting.filter) !== JSON.stringify(painting.filter)
    ) {
      void putFrameTogether(clips, painting);
      return;
    }
    setFrameDraft({ clips, painting });
    setClipsEditorOpen(false);
    // With the cover chosen for it, which is still kept.
    setMediaFiles([made.media]);
    setStep('caption');
  };

  /** The back of the composer's own bar. */
  const goBack = () => {
    // A Frame put together from clips goes back to its clips.
    if (onCaptionOfClips) {
      backToClips();
      return;
    }
    // Composed story: back reopens the immersive editor (don't wipe to upload)
    if (isStoryMode && step === 'edit' && isComposed) {
      setShowStoryComposer(true);
      return;
    }
    // From the gallery, back to the camera, unless the gallery opened by
    // itself because there is no camera.
    if (step === 'upload' && showPicker && !pickerIsStart && !galleryFirst) {
      setShowPicker(false);
      return;
    }
    reset();
  };

  const makingFrame =
    frameDraft !== null &&
    (clipsEditorOpen || assembly !== null || onCaptionOfClips);
  // Clips on the camera or in their editor, or the Frame made of them.
  const holdsClips = makingFrame || cameraHolds;
  // A post, or a Frame from the gallery: back goes a step at a time too. A
  // story has its own editor, which asks by itself.
  const holdsPost =
    !isStoryMode && (mediaFiles.length > 0 || caption.length > 0);
  const losesWork =
    !leaving && (holdsClips || (holdsPost && hasPostWork(composer)));
  /** Asks before going elsewhere, saying what is lost. */
  const askToLeave = (leave: () => void) =>
    setQuestion({ ask: holdsClips ? 'clips' : 'post', leave });

  useBackGuard(
    () => {
      // On its way out already.
      if (isPending) return;
      if (question) setQuestion(null);
      else if (showDiscardConfirm) setShowDiscardConfirm(false);
      else if (assembly) setQuestion({ ask: 'stop' });
      else if (clipsEditorOpen) setQuestion({ ask: 'clips' });
      else if (cameraHolds) askToLeave(reset);
      else if (subScreen !== 'none') setSubScreen('none');
      else if (showFrameTrim) composer.handleFrameTrimCancel();
      else if (currentEditIndex !== null) setCurrentEditIndex(null);
      else goBack();
    },
    !leaving && (holdsClips || holdsPost),
  );
  // Over the story editor, back closes the music, the place or the close
  // friends, and not the story under them.
  useBackGuard(
    () => setSubScreen('none'),
    isStoryMode && showStoryComposer && subScreen !== 'none',
  );
  useLeaveGuard(losesWork && !isPending, askToLeave);
  useUnloadGuard(losesWork);

  const answerQuestion = () => {
    setQuestion(null);
    if (question?.ask === 'stop') {
      backToClips();
      return;
    }
    if (question?.leave) {
      setLeaving(true);
      stopAssembly();
      void stepOffBackGuard().then(question.leave);
      return;
    }
    // The clips are let go: back to the camera.
    assembled.current = null;
    setClipsEditorOpen(false);
    setFrameDraft(null);
  };

  const stopping = question?.ask === 'stop';
  const dialogs = (
    <>
      <ConfirmModal
        isOpen={question !== null}
        onClose={() => setQuestion(null)}
        onConfirm={answerQuestion}
        title={
          stopping
            ? t('frames.assembly.stop_title')
            : question?.ask === 'post'
              ? t('createPost.discard.title')
              : t('frames.clips.discard_title')
        }
        message={
          stopping
            ? t('frames.assembly.stop_message')
            : question?.ask === 'post'
              ? t('createPost.discard.message')
              : t('frames.clips.discard_message')
        }
        confirmText={
          stopping ? t('frames.assembly.stop') : t('createPost.discard.confirm')
        }
        cancelText={
          stopping ? t('frames.assembly.keep') : t('createPost.discard.cancel')
        }
        isDestructive={!stopping}
      />
      <ConfirmModal
        isOpen={showDiscardConfirm}
        onClose={() => setShowDiscardConfirm(false)}
        onConfirm={confirmDiscard}
        title={t('createPost.discard.title')}
        message={t('createPost.discard.message')}
        confirmText={t('createPost.discard.confirm')}
        cancelText={t('createPost.discard.cancel')}
      />
    </>
  );

  if (assembly)
    return (
      <>
        <SEO title={documentTitle} noIndex />
        <FrameAssemblyProgress step={assembly} onCancel={backToClips} />
        {dialogs}
      </>
    );

  if (clipsEditorOpen && frameDraft)
    return (
      <>
        <SEO title={documentTitle} noIndex />
        <FrameClipsEditor
          clips={frameDraft.clips}
          painting={frameDraft.painting}
          onDone={goOnWithClips}
          onCancel={() => setQuestion({ ask: 'clips' })}
        />
        {dialogs}
      </>
    );

  if (isStarting)
    return (
      <div
        className={`${CREATE_FULL_SCREEN} flex items-center justify-center text-white font-medium`}
      >
        <SEO title={documentTitle} noIndex />
        {t('createPost.edit.loading_story_editor')}
      </div>
    );

  if (showFrameTrim || showStoryComposer || currentEditIndex !== null)
    return (
      <ComposerProvider value={composer}>
        <SEO title={documentTitle} noIndex />
        <div className="contents" inert={showStoryComposer && !!shareStep}>
          {editorOverlay}
        </div>
        {showStoryComposer && shareStep ? (
          <ShareProgress step={shareStep} />
        ) : null}
        {/* Music, place and close friends open over the story editor, which
            stays as it is underneath. */}
        {showStoryComposer && subScreen !== 'none' ? (
          <div className="beside-sidebar fixed inset-0 z-60 flex items-center justify-center bg-black/80">
            <ComposerChrome size="fit">
              <SubScreenRouter clipWindowMs={clipWindowMs} />
            </ComposerChrome>
          </div>
        ) : null}
        {dialogs}
      </ComposerProvider>
    );

  if (subScreen !== 'none') {
    return (
      <ComposerProvider value={composer}>
        <SEO title={documentTitle} noIndex />
        <ComposerChrome size="fit">
          <SubScreenRouter clipWindowMs={clipWindowMs} />
        </ComposerChrome>
        {dialogs}
      </ComposerProvider>
    );
  }

  if (step === 'upload' && !showPicker && !galleryFirst) {
    return (
      <ComposerProvider value={composer}>
        <SEO title={documentTitle} noIndex />
        <StoryCapture
          mode={liveMode ? 'LIVE' : mode}
          onModeChange={(next) => {
            setLiveMode(next === 'LIVE');
            if (next !== 'LIVE' && next !== mode) {
              navigate(`/create?mode=${next.toLowerCase()}`, { replace: true });
            }
          }}
          onGoLive={() => navigate('/live/broadcast')}
          onNoCamera={() => {
            setPickerIsStart(true);
            setShowPicker(true);
          }}
          onCapture={(file) =>
            handleFileSelect(
              {
                target: { files: [file] as unknown as FileList },
              } as Pick<React.ChangeEvent<HTMLInputElement>, 'target'>,
              { taken: true },
            )
          }
          onOpenGallery={() => {
            // The app's own gallery where it has one; elsewhere, the picker of
            // the device at once, with no other screen before it.
            if (hasDeviceGallery()) setShowPicker(true);
            else fileInputRef.current?.click();
          }}
          onCreate={() => setShowStoryComposer(true)}
          onCaptureClips={
            mode === 'FRAME'
              ? (recorded) => {
                  setFrameDraft({
                    clips: wholeClips(recorded),
                    painting: { layer: null, elements: [] },
                  });
                  setClipsEditorOpen(true);
                }
              : undefined
          }
          onHoldingChange={setCameraHolds}
          onClose={() => (cameraHolds ? askToLeave(reset) : reset())}
        />
        {dialogs}
        <input
          ref={fileInputRef}
          type="file"
          accept={mode === 'FRAME' ? 'video/*' : 'image/*,video/*'}
          multiple={mode === 'POST'}
          className="hidden"
          onChange={handleFileSelect}
        />
      </ComposerProvider>
    );
  }

  return (
    <ComposerProvider value={composer}>
      <SEO title={documentTitle} noIndex />
      <ComposerChrome
        inert={!!shareStep}
        size={step === 'caption' ? 'wide' : 'default'}
        data-testid="content-composer"
        data-create-mode={mode}
      >
        <Header
          onBack={goBack}
          onNext={handleNext}
          title={headerTitle}
          nextLabel={nextLabel}
          isPending={isPending}
          canNext={
            step === 'upload'
              ? galleryNext !== null
              : mediaFiles.length > 0 &&
                !isAddingFiles &&
                !(step === 'caption' && caption.length > 2200)
          }
        />

        <AnimatePresence>
          {isStoryMode && step === 'edit' && (
            <StoryControlsBar
              onOpenMusic={() => setSubScreen('music')}
              selectedAudio={selectedAudio}
              location={location}
              onOpenLocation={() => setSubScreen('location')}
              isCloseFriendsOnly={isCloseFriendsOnly}
              setIsCloseFriendsOnly={setIsCloseFriendsOnly}
              closeFriendsCount={closeFriendsCount}
              onManageCloseFriends={handleManageCloseFriends}
              length={
                storiesPlus.plus
                  ? { hours: storyHours, onChange: setStoryHours }
                  : undefined
              }
            />
          )}
        </AnimatePresence>

        <div
          className={`flex-1 flex flex-col min-h-0 relative ${
            step === 'edit' ? 'overflow-hidden' : 'overflow-y-auto'
          }`}
        >
          <AnimatePresence custom={stepDirection} mode="wait">
            {step === 'upload' && (
              <StepAnimationWrapper
                direction={stepDirection}
                stepKey="upload_step"
              >
                <UploadStep
                  fileInputRef={fileInputRef}
                  handleFileSelect={handleFileSelect}
                  mode={mode}
                  setMode={setMode}
                  allowModeSwitch={!modeLockedFromEntry}
                  onTextStory={() => setShowStoryComposer(true)}
                  onContinueChange={onGalleryNextChange}
                />
              </StepAnimationWrapper>
            )}

            {step === 'edit' && (
              <StepAnimationWrapper
                direction={stepDirection}
                stepKey="edit_step"
              >
                <EditStep
                  mediaFiles={mediaFiles}
                  mode={mode}
                  setMode={setMode}
                  setCurrentEditIndex={setCurrentEditIndex}
                  onChooseEditorTab={setEditorTab}
                  onEditMedia={
                    isStoryMode && isComposed
                      ? () => setShowStoryComposer(true)
                      : undefined
                  }
                  handleRemoveFile={handleRemoveFile}
                  onMoveFile={handleMoveFile}
                  onApplyFilter={handleQuickFilter}
                  fileInputRef={fileInputRef}
                  onAddFiles={handleFileSelect}
                  isAddingFiles={isAddingFiles}
                  allowModeSwitch={!modeLockedFromEntry}
                  postShape={postShape}
                  onPostShapeChange={setPostShape}
                />
              </StepAnimationWrapper>
            )}

            {step === 'caption' && (
              <StepAnimationWrapper
                direction={stepDirection}
                stepKey="caption_step"
              >
                <CaptionStep
                  mediaFiles={mediaFiles}
                  mode={mode}
                  caption={caption}
                  setCaption={setCaption}
                  location={location}
                  setSubScreen={setSubScreen}
                  selectedAudio={selectedAudio}
                  onClearAudio={() => {
                    setSelectedAudio(null);
                    setAudioStartMs(0);
                  }}
                  onOpenMusic={() => setSubScreen('music')}
                  interactiveDraft={interactiveDraft}
                  hasChosenCover={coverTimeMs !== null || Boolean(coverImage)}
                  // Not for a post not out yet, which has nothing to share
                  // until it is.
                  shareToStory={
                    mode === 'POST' && !composer.scheduledAt
                      ? {
                          on: composer.shareToStory,
                          onChange: composer.setShareToStory,
                        }
                      : undefined
                  }
                  postShape={postShape}
                />
              </StepAnimationWrapper>
            )}
          </AnimatePresence>
        </div>
      </ComposerChrome>

      {shareStep ? <ShareProgress step={shareStep} /> : null}
      {dialogs}
    </ComposerProvider>
  );
}
