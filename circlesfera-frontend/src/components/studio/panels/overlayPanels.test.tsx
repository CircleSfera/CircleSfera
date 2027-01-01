import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStudioPro } from '../../../hooks/useStudioPro';
import { useStudioStore } from '../../../stores/studioStore';
import {
  mediaClip,
  openStudioProject,
  studioClip,
  studioTrack,
} from '../../../test/studio-fixtures';
import { renderWithProviders } from '../../../test/test-utils';
import {
  loadCutoutModel,
  useCutoutModel,
} from '../../../utils/studioCutoutModel';
import {
  BLUE_SCREEN,
  DEFAULT_CHROMA_SOFTNESS,
  DEFAULT_CHROMA_STRENGTH,
  GREEN_SCREEN,
} from '../../../utils/studioOverlay';
import BlendPanel from './BlendPanel';
import ChromaPanel from './ChromaPanel';
import CutoutPanel from './CutoutPanel';

vi.mock('../../../hooks/useStudioPro', () => ({ useStudioPro: vi.fn() }));
vi.mock('../../../utils/studioCutoutModel', async () => {
  const { create } = await import('zustand');
  return {
    loadCutoutModel: vi.fn(async () => undefined),
    useCutoutModel: create(() => ({ state: 'idle' })),
  };
});

const store = () => useStudioStore.getState();
const open = (selectedClipId: string) =>
  openStudioProject(
    [
      studioTrack('v1', 'video', [mediaClip('main', { startAt: 0 })]),
      studioTrack('v2', 'video', [mediaClip('over', { trackId: 'v2' })]),
    ],
    { selectedClipId },
  );

describe('the blend of a layer', () => {
  beforeEach(() => open('over'));

  it('sets its mode and its shape, each in a step of undo', () => {
    renderWithProviders(<BlendPanel />);
    expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Heart' }));
    expect(studioClip('over')).toMatchObject({
      blend: 'screen',
      shape: 'heart',
    });
    expect(store().past).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Heart' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('is not offered for a clip of the main track', () => {
    open('main');
    const view = renderWithProviders(<BlendPanel />);
    expect(view.container).toBeEmptyDOMElement();
  });
});

describe('the green screen of a layer', () => {
  beforeEach(() => open('over'));

  it('takes green or blue out, with its strength and softness, and turns off', () => {
    renderWithProviders(<ChromaPanel />);
    expect(screen.getByRole('button', { name: 'Off' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Green' }));
    expect(studioClip('over').chroma).toEqual({
      color: GREEN_SCREEN,
      strength: DEFAULT_CHROMA_STRENGTH,
      softness: DEFAULT_CHROMA_SOFTNESS,
    });
    fireEvent.change(screen.getByRole('slider', { name: /Strength/ }), {
      target: { value: '70' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Blue' }));
    expect(studioClip('over').chroma).toMatchObject({
      color: BLUE_SCREEN,
      strength: 70,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    expect(studioClip('over').chroma).toBeUndefined();
  });

  it('picks a colour from the video, showing it once picked', () => {
    renderWithProviders(<ChromaPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Pick colour' }));
    expect(store().pickingColor).toBe(true);
    expect(screen.getByText(/Tap the colour to remove/)).toBeInTheDocument();
    act(() => {
      store().setPickingColor(false);
      store().updateClip('over', {
        chroma: { color: '#123456', strength: 40, softness: 20 },
      } as never);
    });
    const pick = screen.getByRole('button', { name: 'Pick colour' });
    expect(pick.querySelector('span[style]')).toHaveStyle({
      backgroundColor: '#123456',
    });
  });

  it('stops picking when another panel opens or another clip is chosen', () => {
    act(() => store().setOpenSheet('chroma'));
    act(() => store().setPickingColor(true));
    act(() => store().setOpenSheet('blend'));
    expect(store().pickingColor).toBe(false);
    act(() => store().setPickingColor(true));
    act(() => store().selectClip('main'));
    expect(store().pickingColor).toBe(false);
  });

  it('is not offered for a clip of the main track', () => {
    open('main');
    const view = renderWithProviders(<ChromaPanel />);
    expect(view.container).toBeEmptyDOMElement();
  });
});

describe('the background of a layer', () => {
  const withPro = (pro: boolean) =>
    vi
      .mocked(useStudioPro)
      .mockReturnValue({ pro, pending: false, failed: false });
  const person = () => screen.getByRole('button', { name: 'Only the person' });
  const kept = () =>
    screen.getByRole('button', { name: 'With its background' });

  beforeEach(() => {
    vi.mocked(loadCutoutModel).mockClear();
    useCutoutModel.setState({ state: 'idle' });
    withPro(true);
    open('over');
  });

  it('goes around the person and comes back, and takes the place of a green screen', () => {
    store().updateClip('over', {
      chroma: { color: GREEN_SCREEN, strength: 40, softness: 20 },
    } as never);
    renderWithProviders(<CutoutPanel />);
    expect(kept()).toHaveAttribute('aria-pressed', 'true');
    expect(loadCutoutModel).not.toHaveBeenCalled();
    fireEvent.click(person());
    expect(studioClip('over')).toMatchObject({ cutout: true });
    expect(studioClip('over').chroma).toBeUndefined();
    expect(person()).toHaveAttribute('aria-pressed', 'true');
    expect(loadCutoutModel).toHaveBeenCalledTimes(1);
    fireEvent.click(kept());
    expect(studioClip('over').cutout).toBeUndefined();
  });

  it('comes back when a green screen is chosen instead', () => {
    store().updateClip('over', { cutout: true } as never);
    renderWithProviders(<ChromaPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Green' }));
    expect(studioClip('over').cutout).toBeUndefined();
    expect(studioClip('over').chroma?.color).toBe(GREEN_SCREEN);
  });

  it('says it is getting ready, and lets one try again when it could not', () => {
    store().updateClip('over', { cutout: true } as never);
    renderWithProviders(<CutoutPanel />);
    act(() => useCutoutModel.setState({ state: 'loading' }));
    expect(screen.getByRole('status')).toHaveTextContent(/Getting the cut-out/);
    act(() => useCutoutModel.setState({ state: 'failed' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /could not be prepared/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(loadCutoutModel).toHaveBeenCalledTimes(2);
  });

  it('needs Edits Studio Pro to be taken out, and not to be put back', () => {
    withPro(false);
    const view = renderWithProviders(<CutoutPanel />);
    expect(person()).toBeDisabled();
    expect(screen.getByTestId('cutout-pro-note')).toBeInTheDocument();
    view.unmount();
    store().updateClip('over', { cutout: true } as never);
    renderWithProviders(<CutoutPanel />);
    fireEvent.click(kept());
    expect(studioClip('over').cutout).toBeUndefined();
  });

  it('is not offered for a clip of the main track', () => {
    open('main');
    const view = renderWithProviders(<CutoutPanel />);
    expect(view.container).toBeEmptyDOMElement();
  });
});
