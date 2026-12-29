// Facade state hook for useCreatePost
import {
  DEFAULT_POST_SHAPE,
  type PlaceInput,
  type PostShape,
  STORY_HOURS,
  type StoryLengthHours,
} from '@circlesfera/shared';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { CropData, VideoData } from '../components/PhotoEditor';
import type { PhotoEditorSavedState } from '../components/photo-editor/photoEditor.types';
import type { StoryStroke } from '../components/story/Editor/StoryCanvas';
import type { StoryCanvasSize } from '../components/story/storyComposer.export';
import type { StoryPhotoEdit } from '../components/story/storyPhoto';
import type { StudioTemplateHandoff } from '../stores/uiStore';
import type { Audio as AudioTrack, StoryElement } from '../types';

export type CreateMode = 'POST' | 'STORY' | 'FRAME';
export type Step = 'upload' | 'edit' | 'caption';
export type SubScreen =
  | 'none'
  | 'location'
  | 'accessibility'
  | 'advanced'
  | 'tags'
  | 'interactive'
  | 'music'
  | 'cover'
  | 'close_friends';

export type InteractiveDraft =
  | { kind: 'poll'; question: string; options: [string, string] }
  | { kind: 'qna'; prompt: string }
  | null;

export interface PostTagData {
  profileId: string;
  username: string;
  x: number;
  y: number;
}

/** A painted layer, and the video it belongs to. */
export interface StoryOverlay {
  video: File;
  layer: File;
}

export interface MediaFile {
  file: File;
  url: string; // Blob URL
  type: 'image' | 'video';
  /** Taken with the camera of the composer: it is in no gallery. */
  taken?: boolean;
  filter?: string;
  cropData?: CropData;
  overlayDataUrl?: string;
  videoData?: VideoData;
  remoteUrl?: string;
  /** What was chosen in the photo editor, to open it again the same way. */
  editorState?: PhotoEditorSavedState;
  /** What was painted on the photo of a post, to open it again the same way. */
  canvasEdit?: PostCanvasEdit;
  /**
   * A Frame the server put together from its clips, already stored at
   * `remoteUrl`: published as it is, never made again or sent again.
   */
  assembledFrame?: boolean;
}

/** A photo of a post edited on the canvas: what it started from and added. */
export interface PostCanvasEdit {
  /** The photo as it was before, with its earlier edits in it. */
  base: File;
  elements: StoryElement[];
  photo?: StoryPhotoEdit;
  strokes?: StoryStroke[];
}

export function useCreatePostState() {
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get('mode');
  const initialMode =
    modeParam === 'story' || modeParam === 'circle'
      ? 'STORY'
      : modeParam === 'frame'
        ? 'FRAME'
        : 'POST';

  const [mode, setMode] = useState<CreateMode>(initialMode);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const [step, setStep] = useState<Step>('upload');
  const [subScreen, setSubScreen] = useState<SubScreen>('none');

  const [showFrameTrim, setShowFrameTrim] = useState(false);
  const [frameSourceDurationSec, setFrameSourceDurationSec] = useState(0);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

  const [caption, setCaption] = useState('');
  const [location, setLocation] = useState('');
  const [selectedPlace, setSelectedPlace] = useState<PlaceInput | null>(null);

  const [hideLikes, setHideLikes] = useState(false);
  const [turnOffComments, setTurnOffComments] = useState(false);
  // The moment of a new frame chosen as its cover; none means the automatic one.
  const [coverTimeMs, setCoverTimeMs] = useState<number | null>(null);
  // An image chosen as a new frame's cover instead of a moment.
  const [coverImage, setCoverImage] = useState<File | null>(null);
  const [isSensitive, setIsSensitive] = useState(false);
  // Once a post is published, open one's story with a card of it.
  const [shareToStory, setShareToStory] = useState(false);
  // The shape every item of a post shows in, chosen in the editor.
  const [postShape, setPostShape] = useState<PostShape>(DEFAULT_POST_SHAPE);
  const [selectedAudio, setSelectedAudio] = useState<AudioTrack | null>(null);
  const [audioStartMs, setAudioStartMs] = useState(0);
  // A song already in a video brought from the Edits Studio.
  const [songInVideo, setSongInVideo] = useState<{
    id: string;
    startMs: number;
  } | null>(null);
  // The Studio template of a video brought from the Edits Studio, and
  // whether others may use it from the Frame (off unless turned on).
  const [studioTemplate, setStudioTemplate] =
    useState<StudioTemplateHandoff | null>(null);
  const [offerTemplate, setOfferTemplate] = useState(false);
  const [isCloseFriendsOnly, setIsCloseFriendsOnly] = useState(
    modeParam === 'circle' || searchParams.get('circle') === '1',
  );

  useEffect(() => {
    if (modeParam === 'circle' || searchParams.get('circle') === '1') {
      setIsCloseFriendsOnly(true);
    }
  }, [modeParam, searchParams]);

  const [scheduledAt, setScheduledAt] = useState('');
  const [interactiveDraft, setInteractiveDraft] =
    useState<InteractiveDraft>(null);

  const [storyElements, setStoryElements] = useState<StoryElement[]>([]);
  // The size of the story canvas the elements were placed on.
  const [storyCanvasSize, setStoryCanvasSize] =
    useState<StoryCanvasSize | null>(null);
  const [storyBgStyle, setStoryBgStyle] = useState<string>('');
  // How long the story is shown; longer than a day comes with a plan.
  const [storyHours, setStoryHours] = useState<StoryLengthHours>(STORY_HOURS);
  const [isComposed, setIsComposed] = useState(false);
  // What is painted over a video story, with the video it was painted on,
  // joined to it by the server.
  const [storyOverlay, setStoryOverlay] = useState<StoryOverlay | null>(null);
  const [originalStoryMedia, setOriginalStoryMedia] = useState<{
    file: File;
    url: string;
    type: 'image' | 'video';
    taken?: boolean;
  } | null>(null);

  return {
    mode,
    setMode,
    shareToStory,
    setShareToStory,
    postShape,
    setPostShape,
    step,
    setStep,
    subScreen,
    setSubScreen,
    showFrameTrim,
    setShowFrameTrim,
    frameSourceDurationSec,
    setFrameSourceDurationSec,
    showDiscardConfirm,
    setShowDiscardConfirm,
    caption,
    setCaption,
    location,
    setLocation,
    selectedPlace,
    setSelectedPlace,
    hideLikes,
    setHideLikes,
    turnOffComments,
    setTurnOffComments,
    coverTimeMs,
    setCoverTimeMs,
    coverImage,
    setCoverImage,
    isSensitive,
    setIsSensitive,
    selectedAudio,
    setSelectedAudio,
    audioStartMs,
    setAudioStartMs,
    songInVideo,
    setSongInVideo,
    studioTemplate,
    setStudioTemplate,
    offerTemplate,
    setOfferTemplate,
    isCloseFriendsOnly,
    setIsCloseFriendsOnly,
    scheduledAt,
    setScheduledAt,
    interactiveDraft,
    setInteractiveDraft,
    storyElements,
    setStoryElements,
    storyCanvasSize,
    setStoryCanvasSize,
    storyBgStyle,
    storyHours,
    setStoryHours,
    setStoryBgStyle,
    isComposed,
    setIsComposed,
    storyOverlay,
    setStoryOverlay,
    originalStoryMedia,
    setOriginalStoryMedia,
  };
}
