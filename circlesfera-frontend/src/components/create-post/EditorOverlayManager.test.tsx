import { act, screen } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
} from '../../constants/uploadLimits';
import type { MediaFile } from '../../hooks/useCreatePost';
import { renderInComposer } from '../../test/composer';
import { type Composer, ComposerProvider } from './ComposerContext';
import EditorOverlayManager from './EditorOverlayManager';

type Props = Record<string, any>;

/** The props each editor last received. */
const seen = vi.hoisted(() => ({
  trim: {} as Record<string, any>,
  photo: {} as Record<string, any>,
  story: {} as Record<string, any>,
  canvas: {} as Record<string, any>,
}));

vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn() } }));
vi.mock('./FrameTrimOverlay', () => ({
  default: (props: Props) => {
    seen.trim = props;
    return <div data-testid="trim" />;
  },
}));
vi.mock('../PhotoEditor', () => ({
  default: (props: Props) => {
    seen.photo = props;
    return <div data-testid="photo-editor" />;
  },
}));
vi.mock('../story/StoryComposer', () => ({
  default: (props: Props) => {
    seen.story = props;
    return <div data-testid="story-composer" />;
  },
}));
vi.mock('./PostCanvasEditor', () => ({
  default: (props: Props) => {
    seen.canvas = props;
    return <div data-testid="post-canvas" />;
  },
}));
const paint = vi.hoisted(() => ({ painted: true }));
vi.mock('../story/storyComposer.export', () => ({
  hasPaint: vi.fn(async () => paint.painted),
}));
vi.mock('../../hooks/useCloseFriendsList', () => ({
  useCloseFriendsList: () => ({ closeFriendsCount: 3 }),
}));

vi.mock('../../hooks/useStoriesPlus', () => ({
  useStoriesPlus: (enabled: boolean) => ({ plus: enabled, known: enabled }),
}));

const media = (
  type: 'image' | 'video',
  over: Partial<MediaFile> = {},
): MediaFile => ({
  file: new File(['x'], `a.${type === 'video' ? 'mp4' : 'jpg'}`),
  url: `blob:${type}`,
  type,
  ...over,
});

/** What the page itself holds; the rest comes from the composer. */
const OF_THE_PAGE = ['showStoryComposer', 'initialEditorTab'];

function show(more: Props = {}) {
  const props = {
    mode: 'POST',
    showStoryComposer: false,
    setShowStoryComposer: vi.fn(),
    currentEditIndex: null,
    setCurrentEditIndex: vi.fn(),
    showFrameTrim: false,
    frameSourceDurationSec: 0,
    mediaFiles: [] as MediaFile[],
    setMediaFiles: vi.fn(),
    setIsComposed: vi.fn(),
    setStep: vi.fn(),
    discardStory: vi.fn(),
    setStoryOverlay: vi.fn(),
    originalStoryMedia: null,
    setOriginalStoryMedia: vi.fn(),
    storyElements: [],
    storyBgStyle: '',
    setStoryElements: vi.fn(),
    setStoryCanvasSize: vi.fn(),
    setStoryBgStyle: vi.fn(),
    handleFilterSave: vi.fn(),
    handleFrameTrimConfirm: vi.fn(),
    handleFrameTrimCancel: vi.fn(),
    isProcessingEdit: false,
    setIsCloseFriendsOnly: vi.fn(),
    setSubScreen: vi.fn(),
    selectedAudio: null,
    location: '',
    handleSubmit: vi.fn(),
    isPending: false,
    ...more,
  };
  const composer = Object.fromEntries(
    Object.entries(props).filter(([key]) => !OF_THE_PAGE.includes(key)),
  );
  const view = renderInComposer(
    <EditorOverlayManager
      showStoryComposer={props.showStoryComposer}
      setShowStoryComposer={props.setShowStoryComposer}
      initialEditorTab={(more as Props).initialEditorTab}
    />,
    composer,
  );
  return { props, ...view };
}

describe('EditorOverlayManager', () => {
  beforeEach(() => {
    seen.trim = {};
    seen.photo = {};
    seen.story = {};
    URL.createObjectURL = vi.fn(() => 'blob:made');
  });

  it('shows nothing when no editor is open', () => {
    const { container } = show();

    expect(container).toBeEmptyDOMElement();
  });

  describe('the trim of a frame', () => {
    it('opens on the part already chosen', () => {
      show({
        showFrameTrim: true,
        frameSourceDurationSec: 200,
        mediaFiles: [
          media('video', {
            videoData: { startTime: 5, endTime: 35, muted: true },
          }),
        ],
      });

      expect(screen.getByTestId('trim')).toBeInTheDocument();
      expect(seen.trim).toMatchObject({
        url: 'blob:video',
        sourceDurationSec: 200,
        initialWindow: { startTime: 5, endTime: 35 },
        muted: true,
      });
    });

    it('starts on the longest Frame from the start, or on the whole video when it is shorter', () => {
      const long = show({
        showFrameTrim: true,
        frameSourceDurationSec: FRAME_MAX_DURATION_SEC * 2,
        mediaFiles: [media('video')],
      });
      expect(seen.trim.initialWindow).toEqual({
        startTime: 0,
        endTime: FRAME_MAX_DURATION_SEC,
      });
      long.unmount();

      const short = FRAME_MIN_DURATION_SEC + 1;
      show({
        showFrameTrim: true,
        frameSourceDurationSec: short,
        mediaFiles: [media('video')],
      });
      expect(seen.trim.initialWindow).toEqual({ startTime: 0, endTime: short });
    });

    it('does not open for a photo', () => {
      show({ showFrameTrim: true, mediaFiles: [media('image')] });

      expect(screen.queryByTestId('trim')).toBeNull();
    });
  });

  describe('sharing a video story from its editor', () => {
    const clip = new File(['v'], 'clip.mp4', { type: 'video/mp4' });

    it('keeps the video as the media and what is painted over it as its layer', async () => {
      paint.painted = true;
      const { props, rerender } = show({
        mode: 'STORY',
        showStoryComposer: true,
        mediaFiles: [{ file: clip, url: 'blob:clip', type: 'video' }],
      });
      await screen.findByTestId('story-composer');

      await act(() =>
        seen.story.onPost(
          new Blob(['png']),
          { width: 360, height: 640 },
          'everyone',
          clip,
        ),
      );

      // The video is already the media: it is not replaced by a picture.
      expect(props.setMediaFiles).not.toHaveBeenCalled();
      const [[overlay]] = props.setStoryOverlay.mock.calls;
      expect(overlay.video).toBe(clip);
      expect(overlay.layer).toBeInstanceOf(File);
      expect(overlay.layer.name).toBe('story_layer.png');
      expect(props.setIsComposed).toHaveBeenCalledWith(true);

      const { showStoryComposer, setShowStoryComposer, ...composer } = props;
      rerender(
        <ComposerProvider value={composer as unknown as Composer}>
          <EditorOverlayManager
            showStoryComposer={showStoryComposer}
            setShowStoryComposer={setShowStoryComposer}
          />
        </ComposerProvider>,
      );
      expect(props.handleSubmit).toHaveBeenCalledTimes(1);
    });

    it('sends no layer when nothing is painted, and takes a video chosen in the editor as the media', async () => {
      paint.painted = false;
      const { props } = show({ mode: 'STORY', showStoryComposer: true });
      await screen.findByTestId('story-composer');

      await act(() =>
        seen.story.onPost(
          new Blob(['png']),
          { width: 360, height: 640 },
          undefined,
          clip,
        ),
      );

      expect(props.setStoryOverlay).toHaveBeenCalledWith(null);
      expect(props.setMediaFiles).toHaveBeenCalledWith([
        { file: clip, url: 'blob:made', type: 'video' },
      ]);
    });
  });

  describe('sharing a story from its editor', () => {
    it('shares it to everyone once the composed picture is the media, and stays open meanwhile', async () => {
      const { props, rerender } = show({
        mode: 'STORY',
        showStoryComposer: true,
      });
      await screen.findByTestId('story-composer');

      await act(() =>
        seen.story.onPost(
          new Blob(['png']),
          { width: 360, height: 640 },
          'everyone',
        ),
      );

      expect(props.setIsCloseFriendsOnly).toHaveBeenCalledWith(false);
      expect(props.setShowStoryComposer).not.toHaveBeenCalled();
      expect(props.setStep).not.toHaveBeenCalled();
      expect(props.handleSubmit).not.toHaveBeenCalled();
      expect(seen.story.share.isSharing).toBe(true);

      // The composer now holds the composed picture.
      const [[files]] = props.setMediaFiles.mock.calls;
      const { showStoryComposer, setShowStoryComposer, ...composer } = props;
      rerender(
        <ComposerProvider
          value={{ ...composer, mediaFiles: files } as unknown as Composer}
        >
          <EditorOverlayManager
            showStoryComposer={showStoryComposer}
            setShowStoryComposer={setShowStoryComposer}
          />
        </ComposerProvider>,
      );

      expect(props.handleSubmit).toHaveBeenCalledTimes(1);
    });

    it('shares it to close friends only from their button', async () => {
      const { props } = show({ mode: 'STORY', showStoryComposer: true });
      await screen.findByTestId('story-composer');

      await act(() =>
        seen.story.onPost(
          new Blob(['png']),
          { width: 360, height: 640 },
          'close_friends',
        ),
      );

      expect(props.setIsCloseFriendsOnly).toHaveBeenCalledWith(true);
    });

    it('hands the editor the length of the story and what the plan gives', async () => {
      const setStoryHours = vi.fn();
      show({
        mode: 'STORY',
        showStoryComposer: true,
        storyHours: 24,
        setStoryHours,
      });
      await screen.findByTestId('story-composer');

      expect(seen.story.share.plus).toMatchObject({
        has: true,
        known: true,
        hours: 24,
      });
      seen.story.share.plus.onHoursChange(48);
      expect(setStoryHours).toHaveBeenCalledWith(48);
    });

    it('opens music, place and close friends over the editor', async () => {
      const { props } = show({
        mode: 'STORY',
        showStoryComposer: true,
        selectedAudio: { title: 'Song' },
        location: 'Madrid',
      });
      await screen.findByTestId('story-composer');

      expect(seen.story.share).toMatchObject({
        closeFriendsCount: 3,
        musicTitle: 'Song',
        placeName: 'Madrid',
        isSharing: false,
      });
      seen.story.share.onOpenMusic();
      seen.story.share.onOpenPlace();
      seen.story.share.onManageCloseFriends();
      expect(props.setSubScreen.mock.calls).toEqual([
        ['music'],
        ['location'],
        ['close_friends'],
      ]);
    });
  });

  describe('the story editor', () => {
    it('opens on the original photo, not on the composed one', async () => {
      const original = {
        file: new File(['o'], 'o.jpg'),
        url: 'blob:o',
        type: 'image' as const,
      };
      show({ showStoryComposer: true, originalStoryMedia: original });

      expect(await screen.findByTestId('story-composer')).toBeInTheDocument();
      expect(seen.story.initialMedia).toBe(original.file);
    });

    it('replaces the media with the composed story and goes to the edit step', async () => {
      const { props } = show({ showStoryComposer: true });
      await screen.findByTestId('story-composer');

      await act(() =>
        seen.story.onPost(new Blob(['png']), { width: 360, height: 640 }),
      );

      const [[files]] = props.setMediaFiles.mock.calls;
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ url: 'blob:made', type: 'image' });
      expect(files[0].file.name).toBe('story_composed.png');
      expect(props.setIsComposed).toHaveBeenCalledWith(true);
      expect(props.setShowStoryComposer).toHaveBeenCalledWith(false);
      expect(props.setStep).toHaveBeenCalledWith('edit');
      // Kept to send where its poll or question sits.
      expect(props.setStoryCanvasSize).toHaveBeenCalledWith({
        width: 360,
        height: 640,
      });
    });

    it.each([
      ['a photo', [media('image')]],
      ['nothing', []],
    ])(
      'closing it with %s in it lets the story go, back to the camera',
      async (_what, mediaFiles) => {
        const { props } = show({ showStoryComposer: true, mediaFiles });
        await screen.findByTestId('story-composer');

        seen.story.onClose();

        expect(props.setShowStoryComposer).toHaveBeenCalledWith(false);
        expect(props.discardStory).toHaveBeenCalledTimes(1);
        // Never the old edit step with the picture.
        expect(props.setIsComposed).not.toHaveBeenCalled();
      },
    );

    it('keeps a new background as the original, a video as a video', async () => {
      const { props } = show({ showStoryComposer: true });
      await screen.findByTestId('story-composer');
      const clip = new File(['v'], 'v.mp4', { type: 'video/mp4' });

      seen.story.onBackgroundChange(clip);

      expect(props.setOriginalStoryMedia).toHaveBeenCalledWith({
        file: clip,
        url: 'blob:made',
        type: 'video',
      });
    });
  });

  describe('the photo editor', () => {
    it('opens on the chosen file with the edit it already had', async () => {
      const second = media('image', { filter: 'sepia' });
      show({ currentEditIndex: 1, mediaFiles: [media('image'), second] });

      expect(await screen.findByTestId('photo-editor')).toBeInTheDocument();
      expect(seen.photo.image).toBe(second.file);
      expect(seen.photo.initialState).toMatchObject({ filter: 'sepia' });
    });

    it('opens on the filter of the saved look, not on the whole look', async () => {
      show({
        currentEditIndex: 0,
        mediaFiles: [
          media('image', {
            filter:
              'filter-class:sepia__style:brightness(120%)__temp:100__vignette:0__noise:0',
          }),
        ],
      });
      await screen.findByTestId('photo-editor');

      expect(seen.photo.initialState.filter).toBe('sepia');
    });

    it('opens where it was left: crop, shape, adjustments and drawing', async () => {
      const editorState = {
        filter: 'sepia',
        adjustments: { brightness: 120 },
        cropData: { x: 1, y: 2, width: 30, height: 40, rotation: 90 },
        aspect: 1,
        overlays: [{ id: 'a', type: 'text', text: 'hola', x: 0, y: 0 }],
      };
      const videoData = { startTime: 2, endTime: 9, muted: true };
      show({
        currentEditIndex: 0,
        mediaFiles: [
          media('video', {
            editorState: {
              ...editorState,
              videoData: { startTime: 0, endTime: 5, muted: false },
            } as never,
            videoData,
          }),
        ],
      });
      await screen.findByTestId('photo-editor');

      // The clip window can change on the trim screen too, so it comes
      // from the item.
      expect(seen.photo.initialState).toEqual({ ...editorState, videoData });
    });

    it('leaves the editor on cancel', async () => {
      const { props } = show({
        currentEditIndex: 0,
        mediaFiles: [media('image')],
      });
      await screen.findByTestId('photo-editor');

      seen.photo.onCancel();

      expect(props.setCurrentEditIndex).toHaveBeenCalledWith(null);
    });

    it('opens the video of a frame on its trim, limited to the length of a frame', async () => {
      show({
        currentEditIndex: 0,
        mediaFiles: [media('video')],
        mode: 'FRAME',
      });
      await screen.findByTestId('photo-editor');

      expect(seen.photo.initialTab).toBe('TRIM');
      expect(seen.photo.constrainDuration).toEqual({
        min: FRAME_MIN_DURATION_SEC,
        max: FRAME_MAX_DURATION_SEC,
      });
    });

    it('opens on the tool that was asked for', async () => {
      show({
        currentEditIndex: 0,
        mediaFiles: [media('video')],
        mode: 'FRAME',
        initialEditorTab: 'FILTERS',
      });
      await screen.findByTestId('photo-editor');

      expect(seen.photo.initialTab).toBe('FILTERS');
    });

    it('does not limit the length of a video in a post', async () => {
      show({ currentEditIndex: 0, mediaFiles: [media('video')] });
      await screen.findByTestId('photo-editor');

      expect(seen.photo.initialTab).toBeUndefined();
      expect(seen.photo.constrainDuration).toBeUndefined();
    });

    it('applies a filter to every other file of a carousel, and says so', async () => {
      const files = [media('image'), media('image', { url: 'blob:b' })];
      const { props } = show({ currentEditIndex: 0, mediaFiles: files });
      await screen.findByTestId('photo-editor');

      seen.photo.onApplyToAll('sepia', {
        filter: 'sepia',
        adjustments: { brightness: 110 },
      });

      const [[next]] = props.setMediaFiles.mock.calls;
      // The one being edited keeps what its own editor decides.
      expect(next[0].filter).toBeUndefined();
      expect(next[1].filter).toBe('sepia');
      // The others open on that look next time.
      expect(next[1].editorState).toEqual({
        filter: 'sepia',
        adjustments: { brightness: 110 },
      });
      expect(toast.success).toHaveBeenCalledWith(
        'Filters applied to all files',
      );
    });

    it('does not offer applying to all for a single file', async () => {
      show({ currentEditIndex: 0, mediaFiles: [media('image')] });
      await screen.findByTestId('photo-editor');

      expect(seen.photo.onApplyToAll).toBeUndefined();
    });

    it('says so while an edit is being applied', async () => {
      show({
        currentEditIndex: 0,
        mediaFiles: [media('image')],
        isProcessingEdit: true,
      });

      expect(await screen.findByText('Processing media…')).toBeInTheDocument();
    });
  });

  describe('the layer of a post photo', () => {
    it('opens the full-screen canvas in the shape of the post', async () => {
      show({
        currentEditIndex: 0,
        initialEditorTab: 'OVERLAY',
        postShape: 'LANDSCAPE',
        mediaFiles: [media('image')],
      });

      expect(await screen.findByTestId('post-canvas')).toBeInTheDocument();
      expect(seen.canvas.shape).toBe('LANDSCAPE');
    });

    it('keeps the photo editor for the other tools, and for a story', async () => {
      show({
        currentEditIndex: 0,
        initialEditorTab: 'ADJUST',
        postShape: 'PORTRAIT',
        mediaFiles: [media('image')],
      });
      await screen.findByTestId('photo-editor');
      expect(screen.queryByTestId('post-canvas')).not.toBeInTheDocument();
    });

    it('puts the edited picture in place of the photo, its earlier edits now in it', async () => {
      const { props } = show({
        currentEditIndex: 0,
        initialEditorTab: 'OVERLAY',
        postShape: 'PORTRAIT',
        mediaFiles: [
          media('image', { filter: 'filter-class:moon__style:' }),
          media('video'),
        ],
      });
      await screen.findByTestId('post-canvas');
      const edited = new File(['e'], 'a.png', { type: 'image/png' });
      const edit = { base: edited, elements: [] };

      act(() => seen.canvas.onDone(edited, edit));

      const [[list]] = props.setMediaFiles.mock.calls;
      expect(list[0]).toMatchObject({
        file: edited,
        filter: undefined,
        canvasEdit: edit,
      });
      expect(list[1]).toBe(props.mediaFiles[1]);
      expect(props.setCurrentEditIndex).toHaveBeenCalledWith(null);
    });
  });
});
