import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBackGuard } from '../../hooks/useBackGuard';
import { useLeaveGuard, useUnloadGuard } from '../../hooks/useLeaveGuard';
import type { StoryElement } from '../../types';
import { CREATE_FULL_SCREEN } from '../create-post/createStyles';
import ConfirmModal from '../modals/ConfirmModal';
import type { StoryStroke } from './Editor/StoryCanvas';
import StoryComposerChrome from './StoryComposerChrome';
import StoryComposerShellChrome from './StoryComposerShellChrome';
import StoryComposerStage from './StoryComposerStage';
import StoryComposerTextChrome from './StoryComposerTextChrome';
import type { StoryCanvasSize } from './storyComposer.export';
import {
  type EditorFrame,
  getStoryRootClass,
  type StoryShareRowPlace,
} from './storyComposer.layout';
import type { StoryPhotoEdit } from './storyPhoto';
import type { StoryAudience, StoryShareOptions } from './storyShare.types';
import { useStoryComposerState } from './useStoryComposerState';

interface StoryComposerProps {
  initialMedia?: File | null;
  /** It was just taken with the camera: it is nowhere else. */
  initialMediaTaken?: boolean;
  onPost: (
    blob: Blob,
    canvas: StoryCanvasSize,
    audience?: StoryAudience,
    video?: File | null,
    /** The drawing, to open the editor on it again. */
    strokes?: StoryStroke[],
  ) => void;
  /** Share from the editor; without it the editor ends with "Listo". */
  share?: StoryShareOptions;
  onClose: () => void;
  elements?: StoryElement[];
  /** The drawing it opens with. */
  strokes?: StoryStroke[];
  bgStyle?: string;
  onElementsChange?: (elements: StoryElement[]) => void;
  onBgStyleChange?: (style: string) => void;
  onBackgroundChange?: (file: File) => void;
  /** The shape of what is edited: a story, or a post in its shape. */
  frame?: EditorFrame;
  /** Only text and drawing: what goes over a Frame's video. */
  paintOnly?: boolean;
  /** Where the photo was left, when the editor opens again on it. */
  initialPhoto?: StoryPhotoEdit;
  /** Each change of the photo's place, scale, angle or filter. */
  onPhotoChange?: (photo: StoryPhotoEdit) => void;
}

/** Immersive Story create path. Layout shell only — state in hooks. */
export default function StoryComposer(props: StoryComposerProps) {
  const s = useStoryComposerState(props);
  const { t } = useTranslation();
  const [shareRowPlace, setShareRowPlace] =
    useState<StoryShareRowPlace>('over');
  const isSharing = Boolean(props.share?.isSharing);
  // Back is the X of this editor: it goes to what it was opened from, and asks
  // first when something is lost.
  useBackGuard(() => {
    // On its way out already.
    if (isSharing) return;
    if (s.confirmingClose) s.cancelClose();
    else if (s.textTakeoverActive) s.exitTextTakeover(true);
    else s.onClose();
  });
  // So do a link, and closing the page. Over a Frame's clips or a post, the
  // screen it was opened from asks for all of it.
  useLeaveGuard(Boolean(props.share) && !isSharing, s.requestLeave);
  useUnloadGuard(props.share ? () => isSharing || s.losesWork() : false);

  return (
    <div
      className={`${CREATE_FULL_SCREEN} font-sans flex flex-col ${getStoryRootClass(props.frame)}`}
      data-testid="story-composer"
    >
      <StoryComposerStage
        stagePadClass={s.stagePadClass}
        stageFitClass={s.stageFitClass}
        cardSizeClass={s.cardSizeClass}
        panelOpen={s.panelOpen}
        textTakeoverActive={s.textTakeoverActive}
        textTakeover={s.textTakeover}
        containerRef={s.containerRef}
        canvasScale={s.canvasScale}
        storyCanvasRef={s.storyCanvasRef}
        initialStrokes={props.strokes}
        bgStyle={s.bgStyle}
        backgroundUrl={s.backgroundUrl}
        background={s.background}
        bgBlur={s.bgBlur}
        bgDarken={s.bgDarken}
        brushColor={s.brushColor}
        brushWidth={s.brushWidth}
        brush={s.brush}
        activeTab={s.activeTab}
        elements={s.elements}
        selectedElementId={s.selectedElementId}
        draggingLayer={s.draggingLayer}
        showVGuide={s.showVGuide}
        showHGuide={s.showHGuide}
        textEditorRef={s.textEditorRef}
        textInput={s.textInput}
        textStyle={s.textStyle}
        textAlign={s.textAlign}
        textWidth={s.textWidth}
        takeoverPreviewCss={s.takeoverPreviewCss}
        photo={s.photo}
        updatePhoto={s.updatePhoto}
        changePhoto={s.changePhoto}
        setSelectedElementId={s.setSelectedElementId}
        setActiveTab={s.setActiveTab}
        updateElement={s.updateElement}
        commitElements={s.commitElements}
        removeElement={s.removeElement}
        setDraggingLayer={s.setDraggingLayer}
        setShowVGuide={s.setShowVGuide}
        setShowHGuide={s.setShowHGuide}
        openTextEdit={s.openTextEdit}
        onCanvasTap={() => s.handleSelectTab('text')}
        setTextInput={s.setTextInput}
        overlay={
          s.textTakeoverActive ? null : (
            <StoryComposerChrome
              frame={props.frame}
              paintOnly={props.paintOnly}
              onClose={s.onClose}
              onUndo={s.undo}
              onRedo={s.redo}
              canUndo={s.canUndo}
              canRedo={s.canRedo}
              activeTab={s.activeTab}
              onSelectTab={s.handleSelectTab}
              hidden={s.draggingLayer}
              pointerArmed={s.chromePointerArmed}
              share={props.share}
              placeOnStory={s.elements.some((el) => el.type === 'location')}
              musicOnStory={s.elements.some((el) => el.type === 'music')}
              shareRowOver={!s.panelOpen && shareRowPlace === 'over'}
            />
          )
        }
      />

      {!s.textTakeoverActive && (
        <StoryComposerShellChrome
          frame={props.frame}
          paintOnly={props.paintOnly}
          chromePointerArmed={s.chromePointerArmed}
          hidden={s.draggingLayer}
          onShareRowPlace={setShareRowPlace}
          handlePost={s.handlePost}
          share={props.share}
          canPost={s.canPost}
          isExporting={s.isExporting}
          panelOpen={s.panelOpen}
          selectedElementId={s.selectedElementId}
          selectedElement={s.selectedElement}
          activeTab={s.activeTab}
          panelTab={s.panelTab}
          elements={s.elements}
          storyCanvasRef={s.storyCanvasRef}
          brushWidth={s.brushWidth}
          brushColor={s.brushColor}
          brush={s.brush}
          bgStyle={s.bgStyle}
          backgroundUrl={s.backgroundUrl}
          backgroundIsVideo={s.backgroundIsVideo}
          bgBlur={s.bgBlur}
          bgDarken={s.bgDarken}
          activeStickerCategory={s.activeStickerCategory}
          pollQuestion={s.pollQuestion}
          pollOptions={s.pollOptions}
          qnaPrompt={s.qnaPrompt}
          setPanelTab={s.setPanelTab}
          duplicateElement={s.duplicateElement}
          moveElementLayer={s.moveElementLayer}
          updateElement={s.updateElement}
          commitElements={s.commitElements}
          removeElement={s.removeElement}
          setSelectedElementId={s.setSelectedElementId}
          setBrushWidth={s.setBrushWidth}
          setBrushColor={s.setBrushColor}
          setBrush={s.setBrush}
          handleUploadBackground={s.handleUploadBackground}
          handleSelectGradient={s.handleSelectGradient}
          setBgBlur={s.setBgBlur}
          setBgDarken={s.setBgDarken}
          setActiveStickerCategory={s.setActiveStickerCategory}
          addSticker={s.addSticker}
          setPollQuestion={s.setPollQuestion}
          setPollOptions={s.setPollOptions}
          addPoll={s.addPoll}
          addElement={s.addElement}
          openTab={s.handleSelectTab}
          setQnaPrompt={s.setQnaPrompt}
          addQna={s.addQna}
          applyTemplate={s.applyTemplate}
        />
      )}

      {s.textTakeoverActive && s.textTakeover && (
        <StoryComposerTextChrome
          textTakeover={s.textTakeover}
          selectedElementId={s.selectedElementId}
          textColor={s.textColor}
          textStyle={s.textStyle}
          textAlign={s.textAlign}
          textFont={s.textFont}
          textFontSize={s.textFontSize}
          textLetterSpacing={s.textLetterSpacing}
          textWidth={s.textWidth}
          textGradientColors={s.textGradientColors}
          exitTextTakeover={s.exitTextTakeover}
          setTextColor={s.setTextColor}
          setTextGradientColors={s.setTextGradientColors}
          setTextStyle={s.setTextStyle}
          setTextAlign={s.setTextAlign}
          setTextFont={s.setTextFont}
          setTextFontSize={s.setTextFontSize}
          setTextLetterSpacing={s.setTextLetterSpacing}
          setTextWidth={s.setTextWidth}
          updateElement={s.updateElement}
          plus={props.share?.plus}
        />
      )}

      <input
        ref={s.fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={s.handleFileChange}
      />
      <ConfirmModal
        isOpen={s.confirmingClose}
        onClose={s.cancelClose}
        onConfirm={s.confirmClose}
        // A story goes whole; a Frame or a post keeps what it had.
        title={
          props.share
            ? t('createPost.storyComposer.discard_title')
            : t('createPost.storyComposer.discard_changes_title')
        }
        message={
          props.share
            ? t('createPost.storyComposer.discard_message')
            : t('createPost.storyComposer.discard_changes_message')
        }
        confirmText={t('createPost.discard.confirm')}
        cancelText={t('createPost.discard.cancel')}
      />
    </div>
  );
}
