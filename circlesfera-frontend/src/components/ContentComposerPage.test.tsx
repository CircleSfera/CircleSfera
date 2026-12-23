import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { probeVideoDuration } from '../constants/uploadLimits';
import { useCloseFriendsList } from '../hooks/useCloseFriendsList';
import { leaveScreen } from '../hooks/useLeaveGuard';
import { goBack, historyAtRest } from '../test/history';
import { renderWithProviders } from '../test/test-utils';
import ContentComposerPage from './ContentComposerPage';
import { assembleFrame } from './create-post/frameAssembly';
import { pictureFile } from './story/storyStart';

type Props = Record<string, any>;

/** What the composer hook holds; each test sets what it needs. */
const composer = vi.hoisted(() => ({ state: {} as Record<string, any> }));
/** The props each piece of the screen last received. */
const seen = vi.hoisted(() => ({
  overlay: {} as Record<string, any>,
  subScreen: {} as Record<string, any>,
  upload: {} as Record<string, any>,
  edit: {} as Record<string, any>,
  caption: {} as Record<string, any>,
  storyBar: {} as Record<string, any>,
  capture: {} as Record<string, any>,
  clips: {} as Record<string, any>,
  title: '',
}));

vi.mock('../hooks/useCreatePost', () => ({
  useCreatePost: () => composer.state,
}));
vi.mock('../hooks/useCloseFriendsList', () => ({
  useCloseFriendsList: vi.fn(() => ({ closeFriendsCount: 4 })),
}));
vi.mock('./story/storyStart', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./story/storyStart')>()),
  pictureFile: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('../constants/uploadLimits', async (original) => ({
  ...(await original<typeof import('../constants/uploadLimits')>()),
  probeVideoDuration: vi.fn(),
}));
vi.mock('./create-post/frameAssembly', () => ({ assembleFrame: vi.fn() }));
vi.mock('./create-post/FrameClipsEditor', () => ({
  default: (props: Props) => {
    seen.clips = props;
    return <div data-testid="clips-editor" />;
  },
}));
vi.mock('./common/SEO', () => ({
  default: ({ title }: { title: string }) => {
    seen.title = title;
    return null;
  },
}));
vi.mock('./create-post/ComposerChrome', () => ({
  default: ({ children, size, ...rest }: Props) => (
    <div data-testid="chrome" data-size={size} {...rest}>
      {children}
    </div>
  ),
}));
vi.mock('./create-post/StepAnimationWrapper.tsx', () => ({
  default: ({ children }: Props) => <>{children}</>,
}));
// These two read the composer the page provides, besides their own props.
vi.mock('./create-post/EditorOverlayManager', async () => {
  const { useComposer } = await vi.importActual<
    typeof import('./create-post/ComposerContext')
  >('./create-post/ComposerContext');
  return {
    default: (props: Props) => {
      const held = useComposer();
      seen.overlay = { ...held, ...props };
      return props.showStoryComposer ||
        held.showFrameTrim ||
        held.currentEditIndex !== null ? (
        <div data-testid="editor" />
      ) : null;
    },
  };
});
vi.mock('./create-post/SubScreenRouter', async () => {
  const { useComposer } = await vi.importActual<
    typeof import('./create-post/ComposerContext')
  >('./create-post/ComposerContext');
  return {
    default: (props: Props) => {
      const held = useComposer();
      seen.subScreen = { ...held, ...props };
      return <div data-testid="sub-screen">{held.subScreen}</div>;
    },
  };
});
vi.mock('./create-post/UploadStep', () => ({
  default: (props: Props) => {
    seen.upload = props;
    return <div data-testid="upload-step" />;
  },
}));
vi.mock('./create-post/EditStep', () => ({
  default: (props: Props) => {
    seen.edit = props;
    return <div data-testid="edit-step" />;
  },
}));
vi.mock('./create-post/CaptionStep', () => ({
  default: (props: Props) => {
    seen.caption = props;
    return <div data-testid="caption-step" />;
  },
}));
const gallery = vi.hoisted(() => ({ device: false }));
const screenSize = vi.hoisted(() => ({ wide: false }));
vi.mock('../hooks/useWideScreen', () => ({
  useWideScreen: () => screenSize.wide,
}));
vi.mock('../utils/photoLibrary', () => ({
  hasDeviceGallery: () => gallery.device,
}));
vi.mock('./story/capture/StoryCapture', () => ({
  default: (props: Props) => {
    seen.capture = props;
    return <div data-testid="story-capture" />;
  },
}));
vi.mock('./create-post/StoryControlsBar', () => ({
  default: (props: Props) => {
    seen.storyBar = props;
    return <div data-testid="story-bar" />;
  },
}));

const photo = { type: 'image', file: new File(['x'], 'a.jpg') };
const clip = (videoData?: { startTime: number; endTime: number }) => ({
  type: 'video',
  file: new File(['x'], 'a.mp4'),
  videoData,
});

function compose(
  state: Record<string, unknown> = {},
  address:
    | string
    | { pathname: string; search: string; state: unknown } = '/create',
) {
  const actions = [
    'setMode',
    'setStep',
    'setSubScreen',
    'setMediaFiles',
    'setCurrentEditIndex',
    'handleFrameTrimConfirm',
    'handleFrameTrimCancel',
    'setShowDiscardConfirm',
    'confirmDiscard',
    'setCaption',
    'setLocation',
    'setSelectedPlace',
    'setHideLikes',
    'setTurnOffComments',
    'setIsSensitive',
    'setSelectedAudio',
    'setAudioStartMs',
    'setIsCloseFriendsOnly',
    'setAltTextMap',
    'setTagsMap',
    'handleFileSelect',
    'handleFilterSave',
    'handleRemoveFile',
    'handleMoveFile',
    'handleSubmit',
    'reset',
    'generateAltTextForIndex',
    'setStoryElements',
    'setStoryBgStyle',
    'setIsComposed',
    'setOriginalStoryMedia',
    'setScheduledAt',
    'setInteractiveDraft',
    'setShareToStory',
    'takeAssembledFrame',
  ];
  composer.state = {
    mode: 'POST',
    step: 'upload',
    subScreen: 'none',
    mediaFiles: [],
    postShape: 'PORTRAIT',
    currentEditIndex: null,
    showFrameTrim: false,
    showDiscardConfirm: false,
    caption: '',
    coverTimeMs: null,
    location: '',
    selectedAudio: null,
    audioStartMs: 0,
    isComposed: false,
    isPending: false,
    isProcessingEdit: false,
    frameSourceDurationSec: 0,
    altTextMap: {},
    tagsMap: {},
    coverImage: null,
    interactiveDraft: null,
    scheduledAt: '',
    hideLikes: false,
    turnOffComments: false,
    isSensitive: false,
    fileInputRef: { current: null },
    ...Object.fromEntries(actions.map((name) => [name, vi.fn()])),
    ...state,
  };
  const view = renderWithProviders(<ContentComposerPage />, {
    routerProps: { initialEntries: [address] },
  });
  return { hook: composer.state, ...view };
}

/** Whether the page would close with nothing asked. */
const closesAtOnce = () =>
  window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

/** Past the camera to the upload step, as where there is no camera. */
const pastCamera = () => act(() => seen.capture.onNoCamera());

/** Lets the screen finish reading the length of the video it was given. */
const videoRead = () => act(async () => {});

describe('ContentComposerPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(probeVideoDuration).mockResolvedValue(8);
  });

  describe('what it is called', () => {
    it.each([
      ['POST', 'New Post', 'CircleSfera — New Post'],
      ['FRAME', 'New Frame', 'CircleSfera — New Frame'],
      ['STORY', 'Add to Story', 'CircleSfera — Add to Story'],
    ])('%s', (mode, heading, tabTitle) => {
      // A story is named on its steps after the camera.
      compose(
        mode === 'STORY'
          ? { mode, step: 'edit', mediaFiles: [photo], isComposed: true }
          : { mode },
      );
      if (mode !== 'STORY') pastCamera();

      expect(screen.getByText(heading)).toBeInTheDocument();
      expect(seen.title).toBe(tabTitle);
      expect(screen.getByTestId('content-composer')).toHaveAttribute(
        'data-create-mode',
        mode,
      );
    });
  });

  describe('choosing what to create', () => {
    it('opens a Frame with the song chosen from its page, and only once', async () => {
      const song = {
        id: 'a1',
        title: 'Summer',
        artist: 'Nia',
        url: '/s.mp3',
        duration: 30,
      };
      const { hook } = compose(
        {},
        {
          pathname: '/create',
          search: '?mode=frame',
          state: { frameAudio: song },
        },
      );

      await waitFor(() =>
        expect(hook.setSelectedAudio).toHaveBeenCalledWith(song),
      );
      expect(hook.setSelectedAudio).toHaveBeenCalledTimes(1);
    });

    it('chooses no song when opened plainly', () => {
      const { hook } = compose();
      expect(hook.setSelectedAudio).not.toHaveBeenCalled();
    });

    it('lets the kind be changed when the composer was opened plainly', () => {
      compose();
      pastCamera();

      expect(seen.upload.allowModeSwitch).toBe(true);
    });

    it.each(['post', 'story', 'frame', 'circle'])(
      'keeps the kind chosen on the way in: %s',
      (mode) => {
        compose({}, `/create?mode=${mode}`);
        pastCamera();

        expect(seen.upload.allowModeSwitch).toBe(false);
      },
    );

    it('ignores a kind it does not know', () => {
      compose({}, '/create?mode=whatever');
      pastCamera();

      expect(seen.upload.allowModeSwitch).toBe(true);
    });
  });

  describe('also sharing a post to the story of its author', () => {
    it('offers it for a post that is free and out at once', () => {
      const { hook } = compose({
        step: 'caption',
        mediaFiles: [photo],
        shareToStory: false,
      });

      expect(seen.caption.shareToStory.on).toBe(false);
      seen.caption.shareToStory.onChange(true);
      expect(hook.setShareToStory).toHaveBeenCalledWith(true);
    });

    it.each([
      ['a post not out yet', { scheduledAt: '2099-01-01T10:00' }],
      ['a Frame', { mode: 'FRAME' }],
    ])('does not offer it for %s', (_what, state) => {
      compose({ step: 'caption', mediaFiles: [photo], ...state });

      expect(seen.caption.shareToStory).toBeUndefined();
    });
  });

  describe('moving through the steps', () => {
    it('cannot go on without media', () => {
      compose({ step: 'edit' });

      expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    });

    it('goes on from the gallery of the upload step once something is chosen', () => {
      compose({ step: 'upload' });
      pastCamera();
      const next = screen.getByRole('button', { name: 'Next' });
      expect(next).toBeDisabled();

      const proceed = vi.fn();
      act(() => seen.upload.onContinueChange(proceed));
      expect(next).toBeEnabled();
      fireEvent.click(next);
      expect(proceed).toHaveBeenCalledTimes(1);

      act(() => seen.upload.onContinueChange(null));
      expect(next).toBeDisabled();
    });

    it('goes from editing a post to its caption', () => {
      const { hook } = compose({ step: 'edit', mediaFiles: [photo] });

      fireEvent.click(screen.getByRole('button', { name: 'Next' }));

      expect(hook.setStep).toHaveBeenCalledWith('caption');
      expect(hook.handleSubmit).not.toHaveBeenCalled();
    });

    it('shares a post from the caption step', () => {
      const { hook } = compose({ step: 'caption', mediaFiles: [photo] });
      expect(screen.getByTestId('content-composer')).toHaveAttribute(
        'data-size',
        'wide',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Share' }));

      expect(hook.handleSubmit).toHaveBeenCalledTimes(1);
    });

    it('shares a story straight from editing: it has no caption step', async () => {
      const { hook } = compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [clip()],
        isComposed: true,
      });
      await videoRead();

      fireEvent.click(screen.getByRole('button', { name: 'Share' }));

      expect(hook.handleSubmit).toHaveBeenCalledTimes(1);
      expect(hook.setStep).not.toHaveBeenCalled();
    });

    it('does not share a caption over 2200 characters', () => {
      compose({
        step: 'caption',
        mediaFiles: [photo],
        caption: 'a'.repeat(2201),
      });

      expect(screen.getByRole('button', { name: 'Share' })).toBeDisabled();
    });

    it('shares a caption of exactly 2200 characters', () => {
      compose({
        step: 'caption',
        mediaFiles: [photo],
        caption: 'a'.repeat(2200),
      });

      expect(screen.getByRole('button', { name: 'Share' })).toBeEnabled();
    });

    it('goes back by starting over', () => {
      const { hook } = compose({ step: 'edit', mediaFiles: [photo] });

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));

      expect(hook.reset).toHaveBeenCalledTimes(1);
    });

    it('clears the composed story on the way back to the first step', () => {
      const { hook } = compose({ step: 'upload' });

      expect(hook.setIsComposed).toHaveBeenCalledWith(false);
    });
  });

  describe('stories', () => {
    it('opens the story editor as soon as a photo is chosen', async () => {
      compose({ mode: 'STORY', step: 'edit', mediaFiles: [photo] });

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(seen.overlay.showStoryComposer).toBe(true);
      expect(screen.queryByTestId('content-composer')).not.toBeInTheDocument();
    });

    it('opens the story editor on a video too', async () => {
      compose({ mode: 'STORY', step: 'edit', mediaFiles: [clip()] });

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(seen.overlay.showStoryComposer).toBe(true);
    });

    it('does not open it again once the story is composed', () => {
      compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [photo],
        isComposed: true,
      });

      expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
      expect(screen.getByTestId('story-bar')).toBeInTheDocument();
      expect(seen.storyBar.closeFriendsCount).toBe(4);
    });

    it('goes back to the story editor, keeping the composed story', async () => {
      const { hook } = compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [photo],
        isComposed: true,
      });

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(hook.reset).not.toHaveBeenCalled();
    });

    it('opens the editor from the media of a composed story', async () => {
      compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [photo],
        isComposed: true,
      });

      act(() => seen.edit.onEditMedia());

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
    });

    it('starts on the camera, which hands what it takes to the composer', () => {
      const { hook } = compose({ mode: 'STORY' });

      expect(screen.getByTestId('story-capture')).toBeInTheDocument();
      expect(screen.queryByTestId('upload-step')).not.toBeInTheDocument();

      const file = new File(['x'], 'story.jpg', { type: 'image/jpeg' });
      act(() => seen.capture.onCapture(file));
      const [[event, options]] = hook.handleFileSelect.mock.calls;
      expect(Array.from(event.target.files)).toEqual([file]);
      expect(options).toEqual({ taken: true });

      act(() => seen.capture.onClose());
      expect(hook.reset).toHaveBeenCalled();
    });

    it('starts a text story from the camera', async () => {
      compose({ mode: 'STORY' });

      act(() => seen.capture.onCreate());

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
    });

    it('opens the file picker from the camera on the web', () => {
      gallery.device = false;
      compose({ mode: 'STORY' });
      const input =
        document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error('no file input');
      const click = vi.spyOn(input, 'click').mockImplementation(() => {});

      act(() => seen.capture.onOpenGallery());

      expect(click).toHaveBeenCalled();
      expect(input.accept).toBe('image/*,video/*');
    });

    it('opens the gallery of the iOS app over the camera, and goes back to it', () => {
      gallery.device = true;
      compose({ mode: 'STORY' });

      act(() => seen.capture.onOpenGallery());
      expect(screen.getByTestId('upload-step')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByTestId('story-capture')).toBeInTheDocument();
      gallery.device = false;
    });

    describe('one camera for every format', () => {
      /** The composer, and the address it is at. */
      function composeAt(mode: string) {
        const at = { path: '' };
        function Where() {
          const here = useLocation();
          at.path = `${here.pathname}${here.search}`;
          return null;
        }
        compose({ mode });
        // The page and a probe of the address, in one router.
        cleanup();
        renderWithProviders(
          <>
            <ContentComposerPage />
            <Where />
          </>,
          { routerProps: { initialEntries: ['/create'] } },
        );
        return at;
      }

      it.each(['POST', 'FRAME'])(
        'a %s starts on the camera too, with the row of formats',
        (mode) => {
          compose({ mode });

          expect(screen.getByTestId('story-capture')).toBeInTheDocument();
          expect(screen.queryByTestId('upload-step')).not.toBeInTheDocument();
          expect(seen.capture.mode).toBe(mode);
          expect(seen.capture.onModeChange).toEqual(expect.any(Function));
        },
      );

      it('changing the format changes the address the composer reads it from', () => {
        const at = composeAt('POST');

        act(() => seen.capture.onModeChange('FRAME'));

        expect(at.path).toBe('/create?mode=frame');
      });

      it('live is a mode of the camera that goes on to start the live', () => {
        const at = composeAt('POST');

        act(() => seen.capture.onModeChange('LIVE'));
        expect(seen.capture.mode).toBe('LIVE');
        expect(at.path).toBe('/create');

        act(() => seen.capture.onGoLive());
        expect(at.path).toBe('/live/broadcast');
      });

      it.each([
        ['POST', true, 'image/*,video/*'],
        ['FRAME', false, 'video/*'],
      ] as const)(
        'a %s opens the picker of the device at once, with what it takes',
        (mode, several, takes) => {
          compose({ mode });
          const input =
            document.querySelector<HTMLInputElement>('input[type="file"]');
          if (!input) throw new Error('no file input');
          const click = vi.spyOn(input, 'click').mockImplementation(() => {});

          act(() => seen.capture.onOpenGallery());

          expect(click).toHaveBeenCalledTimes(1);
          expect(input.multiple).toBe(several);
          expect(input.accept).toBe(takes);
          expect(screen.getByTestId('story-capture')).toBeInTheDocument();
        },
      );

      it.each(['POST', 'FRAME'])(
        'on a computer a %s starts on the gallery, and back leaves',
        (mode) => {
          screenSize.wide = true;
          const { hook } = compose({ mode });

          expect(screen.getByTestId('upload-step')).toBeInTheDocument();
          expect(screen.queryByTestId('story-capture')).not.toBeInTheDocument();
          fireEvent.click(screen.getByRole('button', { name: 'Back' }));
          expect(hook.reset).toHaveBeenCalled();
          screenSize.wide = false;
        },
      );

      it('on a computer a story still starts on the camera', () => {
        screenSize.wide = true;
        compose({ mode: 'STORY' });

        expect(screen.getByTestId('story-capture')).toBeInTheDocument();
        screenSize.wide = false;
      });

      it('where there is no camera, the gallery is the start and back leaves', () => {
        const { hook } = compose({ mode: 'POST' });

        pastCamera();
        expect(screen.getByTestId('upload-step')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(hook.reset).toHaveBeenCalled();
      });
    });

    const started = (storyStart: unknown) => ({
      pathname: '/create',
      search: '?mode=story',
      state: { storyStart },
    });
    const card = {
      id: 'c1',
      type: 'answer',
      content: JSON.stringify({ prompt: 'P', answer: 'A' }),
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
    };

    it('opens the editor with what a story started elsewhere brings', async () => {
      const { hook } = compose(
        { mode: 'STORY' },
        started({ elements: [card] }),
      );

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(hook.setStoryElements).toHaveBeenCalledWith([card]);
      expect(hook.setOriginalStoryMedia).not.toHaveBeenCalled();
      expect(pictureFile).not.toHaveBeenCalled();
    });

    it('puts the picture it brings as the background, once it is read', async () => {
      const file = new File(['x'], 'story_background.jpg', {
        type: 'image/jpeg',
      });
      vi.mocked(pictureFile).mockResolvedValue(file);
      const { hook } = compose(
        { mode: 'STORY' },
        started({
          elements: [card],
          backgroundUrl: 'https://res.cloudinary.com/x/s1.jpg',
        }),
      );
      // The editor waits for its background.
      expect(screen.queryByTestId('editor')).not.toBeInTheDocument();

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(pictureFile).toHaveBeenCalledWith(
        'https://res.cloudinary.com/x/s1.jpg',
      );
      expect(hook.setOriginalStoryMedia).toHaveBeenCalledWith(
        expect.objectContaining({ file, type: 'image' }),
      );
      expect(hook.setStoryBgStyle).toHaveBeenCalledWith('');
    });

    it('opens the editor without the picture when it cannot be read, and says so', async () => {
      vi.mocked(pictureFile).mockRejectedValue(new Error('cors'));
      const { hook } = compose(
        { mode: 'STORY' },
        started({
          elements: [card],
          backgroundUrl: 'https://res.cloudinary.com/x/s1.jpg',
        }),
      );

      expect(await screen.findByTestId('editor')).toBeInTheDocument();
      expect(hook.setOriginalStoryMedia).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(
        'The picture of the story could not be opened.',
      );
    });

    it('opens music, place and close friends from the story bar', async () => {
      const { hook } = compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [clip()],
      });
      await videoRead();

      seen.storyBar.onOpenMusic();
      seen.storyBar.onOpenLocation();
      seen.storyBar.onManageCloseFriends();

      expect(hook.setSubScreen.mock.calls).toEqual([
        ['music'],
        ['location'],
        ['close_friends'],
      ]);
    });

    it('goes back from the music, the place or the close friends to the story under them', async () => {
      await historyAtRest();
      const { hook } = compose({
        mode: 'STORY',
        step: 'edit',
        mediaFiles: [photo],
        subScreen: 'music',
      });
      expect(await screen.findByTestId('sub-screen')).toBeInTheDocument();

      await goBack();

      expect(hook.setSubScreen).toHaveBeenCalledExactlyOnceWith('none');
      expect(screen.getByTestId('editor')).toBeInTheDocument();
      expect(hook.reset).not.toHaveBeenCalled();
    });

    it('only loads the close friends for a story', () => {
      compose({ mode: 'POST' }).unmount();
      expect(useCloseFriendsList).toHaveBeenLastCalledWith(false);

      compose({ mode: 'STORY' });
      expect(useCloseFriendsList).toHaveBeenLastCalledWith(true);
    });
  });

  describe('the editors', () => {
    it('shows the photo editor alone while a photo is being edited', () => {
      compose({ step: 'edit', mediaFiles: [photo], currentEditIndex: 0 });

      expect(screen.getByTestId('editor')).toBeInTheDocument();
      expect(screen.queryByTestId('content-composer')).not.toBeInTheDocument();
    });

    it('opens the photo editor on the tool chosen on the edit step', () => {
      const { rerender } = compose({ step: 'edit', mediaFiles: [photo] });

      act(() => seen.edit.onChooseEditorTab('filters'));
      composer.state = { ...composer.state, currentEditIndex: 0 };
      rerender(<ContentComposerPage />);

      expect(seen.overlay.initialEditorTab).toBe('filters');
    });

    it('shows the trim of a frame alone, and tells the editors what is being created', async () => {
      const frame = compose({ mode: 'FRAME', showFrameTrim: true });
      expect(seen.overlay.mode).toBe('FRAME');
      expect(screen.getByTestId('editor')).toBeInTheDocument();
      expect(screen.queryByTestId('content-composer')).not.toBeInTheDocument();
      frame.unmount();

      compose({ mode: 'POST', mediaFiles: [clip()], currentEditIndex: 0 });
      await videoRead();
      expect(seen.overlay.mode).toBe('POST');
    });
  });

  describe('the secondary screens', () => {
    it('show alone, in a card of their own size', () => {
      compose({ subScreen: 'location', mediaFiles: [photo], step: 'caption' });

      expect(screen.getByTestId('sub-screen')).toHaveTextContent('location');
      expect(screen.getByTestId('chrome')).toHaveAttribute('data-size', 'fit');
      expect(screen.queryByTestId('caption-step')).not.toBeInTheDocument();
    });

    it('take the track off from the caption step, back to its start', () => {
      const { hook } = compose({ step: 'caption', mediaFiles: [photo] });

      seen.caption.onClearAudio();
      seen.caption.onOpenMusic();

      expect(hook.setSelectedAudio).toHaveBeenCalledWith(null);
      expect(hook.setAudioStartMs).toHaveBeenCalledWith(0);
      expect(hook.setSubScreen).toHaveBeenCalledWith('music');
    });
  });

  describe('the cover of a frame', () => {
    it('tells the caption step whether one was chosen', async () => {
      compose({
        mode: 'FRAME',
        step: 'caption',
        mediaFiles: [clip()],
      }).unmount();
      expect(seen.caption.hasChosenCover).toBe(false);

      compose({
        mode: 'FRAME',
        step: 'caption',
        mediaFiles: [clip()],
        coverTimeMs: 0,
      }).unmount();
      await videoRead();
      expect(seen.caption.hasChosenCover).toBe(true);

      compose({
        mode: 'FRAME',
        step: 'caption',
        mediaFiles: [clip()],
        coverImage: new File(['jpg'], 'cover.jpg', { type: 'image/jpeg' }),
      });
      expect(seen.caption.hasChosenCover).toBe(true);
    });

    it('hands the chosen moment to its screen', async () => {
      const setCoverTimeMs = vi.fn();
      compose({
        mode: 'FRAME',
        subScreen: 'cover',
        mediaFiles: [clip()],
        coverTimeMs: 1500,
        setCoverTimeMs,
      });
      await videoRead();

      expect(seen.subScreen.coverTimeMs).toBe(1500);
      expect(seen.subScreen.setCoverTimeMs).toBe(setCoverTimeMs);
    });
  });

  describe('how much of a track fits', () => {
    const windowMs = () => seen.subScreen.clipWindowMs;

    it('is the trimmed part of the video', async () => {
      compose({
        subScreen: 'music',
        mediaFiles: [clip({ startTime: 2, endTime: 6.5 })],
      });

      await waitFor(() => expect(windowMs()).toBe(4500));
      expect(probeVideoDuration).not.toHaveBeenCalled();
    });

    it('is the whole video when it has not been trimmed', async () => {
      compose({ subScreen: 'music', mediaFiles: [clip()] });

      await waitFor(() => expect(windowMs()).toBe(8000));
    });

    it('is never under a second', async () => {
      vi.mocked(probeVideoDuration).mockResolvedValue(0.2);
      compose({ subScreen: 'music', mediaFiles: [clip()] });

      await waitFor(() => expect(windowMs()).toBe(1000));
    });

    it('is five seconds for a story with a photo', async () => {
      compose({
        mode: 'STORY',
        subScreen: 'music',
        mediaFiles: [photo],
        isComposed: true,
      });

      await waitFor(() => expect(windowMs()).toBe(5000));
    });

    it('is fifteen seconds for a post with photos, or when the video cannot be read', async () => {
      vi.mocked(probeVideoDuration).mockRejectedValue(new Error('unreadable'));
      compose({ subScreen: 'music', mediaFiles: [clip()] });

      await waitFor(() => expect(probeVideoDuration).toHaveBeenCalled());
      expect(windowMs()).toBe(15_000);
    });
  });

  describe('leaving with changes', () => {
    it('asks first, and discards only on confirming', () => {
      const { hook } = compose({
        step: 'edit',
        mediaFiles: [photo],
        showDiscardConfirm: true,
      });
      expect(screen.getByText('Discard post?')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(hook.setShowDiscardConfirm).toHaveBeenCalledWith(false);
      expect(hook.confirmDiscard).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      expect(hook.confirmDiscard).toHaveBeenCalledTimes(1);
    });
  });

  describe('a Frame made of clips, which is nowhere else yet', () => {
    const recorded = { file: new File(['v'], 'a.webm'), ms: 20_000 };
    const painting = { layer: new Blob(['png']), elements: [{ id: 't' }] };
    const question = () => screen.queryByRole('dialog');
    const answer = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }));
    const back = goBack;
    beforeEach(historyAtRest);

    /** The clips editor, with one clip recorded. */
    function edit(state: Record<string, unknown> = {}) {
      const view = compose({ mode: 'FRAME', ...state }, '/create?mode=frame');
      act(() => seen.capture.onCaptureClips([recorded]));
      expect(screen.getByTestId('clips-editor')).toBeInTheDocument();
      return view;
    }

    /** On to the caption, with the Frame put together. */
    async function caption() {
      const { hook, rerender } = edit();
      vi.mocked(assembleFrame).mockResolvedValue({
        url: '/f.mp4',
        file: new File(['v'], 'frame.mp4'),
      });
      await act(async () => seen.clips.onDone(seen.clips.clips, painting));
      expect(hook.takeAssembledFrame).toHaveBeenCalled();
      composer.state = {
        ...composer.state,
        step: 'caption',
        mediaFiles: [{ ...clip(), assembledFrame: true }],
      };
      rerender(<ContentComposerPage />);
      expect(screen.getByTestId('caption-step')).toBeInTheDocument();
      return { hook, rerender };
    }

    it('asks before the clips are let go, from the X and from back', async () => {
      edit();
      act(() => seen.clips.onCancel());
      expect(question()).toHaveTextContent('Discard the clips?');
      answer('Cancel');
      expect(question()).toBeNull();

      await back();
      expect(question()).toHaveTextContent('Discard the clips?');
      // Back again takes the question away.
      await back();
      expect(question()).toBeNull();
      expect(screen.getByTestId('clips-editor')).toBeInTheDocument();

      await back();
      answer('Discard');
      expect(screen.getByTestId('story-capture')).toBeInTheDocument();
    });

    it('asks before giving up on putting them together, and goes back to them', async () => {
      edit();
      let signal: AbortSignal | undefined;
      vi.mocked(assembleFrame).mockImplementation(
        (_clips, _finish, _onStep, _deps, given) => {
          signal = given;
          return new Promise(() => {});
        },
      );
      await act(async () => seen.clips.onDone(seen.clips.clips, painting));

      await back();
      expect(question()).toHaveTextContent('Stop putting your Frame together?');
      expect(signal?.aborted).toBe(false);
      answer('Keep going');
      expect(signal?.aborted).toBe(false);

      await back();
      answer('Stop');
      expect(signal?.aborted).toBe(true);
      expect(screen.getByTestId('clips-editor')).toBeInTheDocument();
      expect(seen.clips.painting).toBe(painting);
    });

    it('goes back from the caption to the clips with everything on them', async () => {
      const { hook } = await caption();

      await back();

      expect(question()).toBeNull();
      expect(screen.getByTestId('clips-editor')).toBeInTheDocument();
      expect(seen.clips.clips).toHaveLength(1);
      expect(seen.clips.painting).toBe(painting);
      expect(hook.setCaption).not.toHaveBeenCalled();
    });

    it('goes back from a screen of the caption to the caption', async () => {
      const { hook, rerender } = await caption();
      composer.state = { ...composer.state, subScreen: 'cover' };
      rerender(<ContentComposerPage />);

      await back();

      expect(hook.setSubScreen).toHaveBeenCalledWith('none');
      expect(screen.queryByTestId('clips-editor')).toBeNull();
    });

    it.each(['the clips', 'the caption'])(
      'asks before leaving %s for another screen, and then goes there',
      async (where) => {
        if (where === 'the clips') edit();
        else await caption();
        const leave = vi.fn();

        act(() => leaveScreen(leave));
        expect(question()).toHaveTextContent('Discard the clips?');
        answer('Cancel');
        expect(leave).not.toHaveBeenCalled();

        act(() => leaveScreen(leave));
        answer('Discard');
        await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
      },
    );

    it('asks nothing on the camera, with nothing made', () => {
      const { hook } = compose({ mode: 'FRAME' }, '/create?mode=frame');
      const leave = vi.fn();
      leaveScreen(leave);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(closesAtOnce()).toBe(true);
      act(() => seen.capture.onClose());
      expect(hook.reset).toHaveBeenCalledTimes(1);
    });

    it('asks on the camera too, with clips on it: from the X, back, and leaving', async () => {
      const { hook } = compose({ mode: 'FRAME' }, '/create?mode=frame');
      act(() => seen.capture.onHoldingChange(true));
      expect(closesAtOnce()).toBe(false);

      act(() => seen.capture.onClose());
      expect(question()).toHaveTextContent('Discard the clips?');
      answer('Cancel');
      await back();
      expect(question()).toHaveTextContent('Discard the clips?');
      answer('Cancel');
      const leave = vi.fn();
      act(() => leaveScreen(leave));
      expect(question()).toHaveTextContent('Discard the clips?');
      answer('Cancel');
      expect(leave).not.toHaveBeenCalled();
      expect(hook.reset).not.toHaveBeenCalled();

      act(() => seen.capture.onClose());
      answer('Discard');
      await waitFor(() => expect(hook.reset).toHaveBeenCalledTimes(1));
      expect(closesAtOnce()).toBe(true);
    });

    it('goes back to the Frame it already made, cover and all, when the clips are the same', async () => {
      const { hook, rerender } = await caption();
      const made = composer.state.mediaFiles[0];
      const onEditor = async () => {
        await back();
        composer.state = {
          ...composer.state,
          step: 'upload',
          mediaFiles: [],
        };
        rerender(<ContentComposerPage />);
      };
      await onEditor();
      vi.mocked(assembleFrame).mockClear();
      hook.takeAssembledFrame.mockClear();

      const same = { ...painting, filter: seen.clips.painting.filter };
      await act(async () => seen.clips.onDone([...seen.clips.clips], same));
      expect(assembleFrame).not.toHaveBeenCalled();
      // This is what lets a chosen cover go; the Frame is put back instead.
      expect(hook.takeAssembledFrame).not.toHaveBeenCalled();
      expect(hook.setMediaFiles).toHaveBeenLastCalledWith([made]);
      expect(hook.setStep).toHaveBeenLastCalledWith('caption');
    });

    it.each([
      ['a clip cut', (c: Props) => [{ ...c[0], startMs: 100 }], {}],
      ['something else painted', (c: Props) => c, { layer: new Blob(['b']) }],
      [
        'another filter',
        (c: Props) => c,
        { filter: { filterClass: 'moon', strength: 50 } },
      ],
    ])('puts it together again with %s', async (_what, change, over) => {
      const { rerender } = await caption();
      await back();
      composer.state = { ...composer.state, step: 'upload', mediaFiles: [] };
      rerender(<ContentComposerPage />);
      vi.mocked(assembleFrame).mockClear();

      await act(async () =>
        seen.clips.onDone(change(seen.clips.clips), { ...painting, ...over }),
      );
      expect(assembleFrame).toHaveBeenCalledTimes(1);
    });
  });

  describe('a post, or a Frame from the gallery', () => {
    const question = () => screen.queryByRole('dialog');
    const back = goBack;
    beforeEach(historyAtRest);

    it.each(['POST', 'FRAME'])(
      'asks before a %s with something written is left for another screen, or closed',
      async (mode) => {
        compose({
          mode,
          step: 'caption',
          mediaFiles: [photo],
          caption: 'Hola',
        });
        expect(closesAtOnce()).toBe(false);
        const leave = vi.fn();
        act(() => leaveScreen(leave));
        expect(question()).toHaveTextContent('Discard post?');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(leave).not.toHaveBeenCalled();

        act(() => leaveScreen(leave));
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
        expect(closesAtOnce()).toBe(true);
      },
    );

    it('asks nothing with nothing written or edited', () => {
      compose({ step: 'caption', mediaFiles: [photo] });
      const leave = vi.fn();
      leaveScreen(leave);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(closesAtOnce()).toBe(true);
    });

    it('goes back a step at a time, as its own bar does', async () => {
      const { hook, rerender } = compose({
        step: 'caption',
        mediaFiles: [photo],
        caption: 'Hola',
        subScreen: 'location',
      });
      await back();
      expect(hook.setSubScreen).toHaveBeenCalledWith('none');
      expect(hook.reset).not.toHaveBeenCalled();

      composer.state = { ...composer.state, subScreen: 'none' };
      rerender(<ContentComposerPage />);
      await back();
      expect(hook.reset).toHaveBeenCalledTimes(1);
    });

    it('shows how the sharing goes, over the screen it was shared from', () => {
      const { rerender } = compose({
        step: 'caption',
        mediaFiles: [photo],
        caption: 'Hola',
        isPending: true,
        shareStep: { kind: 'uploading', sent: 0.3 },
      });
      expect(screen.getByTestId('share-progress')).toHaveTextContent('30 %');
      expect(screen.getByTestId('content-composer')).toHaveAttribute('inert');

      composer.state = { ...composer.state, isPending: false, shareStep: null };
      rerender(<ContentComposerPage />);
      expect(screen.queryByTestId('share-progress')).not.toBeInTheDocument();
      expect(screen.getByTestId('content-composer')).not.toHaveAttribute(
        'inert',
      );
    });

    it('goes on only once the files being added are ready', () => {
      const { rerender } = compose({
        step: 'edit',
        mediaFiles: [photo],
        isAddingFiles: true,
      });
      const next = () => screen.getByRole('button', { name: 'Next' });
      expect(next()).toBeDisabled();

      composer.state = { ...composer.state, isAddingFiles: false };
      rerender(<ContentComposerPage />);
      expect(next()).toBeEnabled();
    });

    it('asks before the page is closed while it is being shared', () => {
      compose({
        step: 'caption',
        mediaFiles: [photo],
        caption: 'Hola',
        isPending: true,
      });
      expect(closesAtOnce()).toBe(false);
    });
  });
});
