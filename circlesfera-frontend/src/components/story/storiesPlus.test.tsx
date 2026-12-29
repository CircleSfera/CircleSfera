import { fireEvent, screen, within } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import StoryControlsBar from '../create-post/StoryControlsBar';
import StoryBackgroundPanel from './panels/StoryBackgroundPanel';
import StoryLengthPanel from './panels/StoryLengthPanel';
import StoryComposerTextChrome from './StoryComposerTextChrome';
import StoryToolRail from './StoryToolRail';
import {
  FONTS,
  GRADIENTS,
  PLUS_BACKGROUNDS,
  PLUS_FONTS,
} from './storyComposer.constants';
import type { StoryPlusOptions, StoryShareOptions } from './storyShare.types';

vi.mock('react-hot-toast', () => ({ toast: vi.fn() }));

const NOTE = 'Historias Plus viene con los planes Plus, Creator y Business.';

const plus = (over: Partial<StoryPlusOptions> = {}): StoryPlusOptions => ({
  has: true,
  known: true,
  hours: 24,
  onHoursChange: vi.fn(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('how long a story lasts', () => {
  it('is chosen between a day and two with Stories Plus', () => {
    const options = plus();
    renderWithProviders(<StoryLengthPanel plus={options} />, { lng: 'es' });

    expect(screen.getByRole('button', { name: '24 horas' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '48 horas' }));

    expect(options.onHoursChange).toHaveBeenCalledWith(48);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('stays a day without it, and says which plans it comes with', () => {
    const options = plus({ has: false });
    renderWithProviders(<StoryLengthPanel plus={options} />, { lng: 'es' });

    const longer = screen.getByRole('button', { name: '48 horas' });
    expect(longer).toBeDisabled();
    fireEvent.click(longer);
    expect(options.onHoursChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '24 horas' })).toBeEnabled();
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('says nothing of plans while the server has not answered', () => {
    renderWithProviders(
      <StoryLengthPanel plus={plus({ has: false, known: false })} />,
      { lng: 'es' },
    );

    expect(screen.getByRole('button', { name: '48 horas' })).toBeDisabled();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('is a tool of the story editor that says how long it lasts now', () => {
    const onSelectTab = vi.fn();
    const share: StoryShareOptions = {
      closeFriendsCount: 0,
      plus: plus({ hours: 48 }),
      onManageCloseFriends: vi.fn(),
      isSharing: false,
      musicTitle: null,
      onOpenMusic: vi.fn(),
      placeName: null,
      placeStickerName: null,
      onOpenPlace: vi.fn(),
    };
    renderWithProviders(
      <StoryToolRail
        activeTab="none"
        onSelectTab={onSelectTab}
        share={share}
      />,
      { lng: 'es' },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Duración: 48 horas' }));
    expect(onSelectTab).toHaveBeenCalledWith('length');
  });

  it('is chosen for several stories at once, and taken back', () => {
    const onChange = vi.fn();
    const bar = (hours: 24 | 48) => (
      <StoryControlsBar
        onOpenMusic={vi.fn()}
        selectedAudio={null}
        isCloseFriendsOnly={false}
        setIsCloseFriendsOnly={vi.fn()}
        closeFriendsCount={1}
        onManageCloseFriends={vi.fn()}
        length={{ hours, onChange }}
      />
    );
    const { rerender } = renderWithProviders(bar(24), { lng: 'es' });
    fireEvent.click(screen.getByRole('button', { name: '48 horas' }));
    expect(onChange).toHaveBeenLastCalledWith(48);

    rerender(bar(48));
    const longer = screen.getByRole('button', { name: '48 horas' });
    expect(longer).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(longer);
    expect(onChange).toHaveBeenLastCalledWith(24);
  });
});

describe('the backgrounds of a story', () => {
  const show = (options?: StoryPlusOptions) => {
    const onSelectGradient = vi.fn();
    renderWithProviders(
      <StoryBackgroundPanel
        bgStyle=""
        backgroundUrl={null}
        bgBlur={0}
        bgDarken={0}
        onUploadBackground={vi.fn()}
        onSelectGradient={onSelectGradient}
        onBgBlurChange={vi.fn()}
        onBgDarkenChange={vi.fn()}
        plus={options}
      />,
      { lng: 'es' },
    );
    return onSelectGradient;
  };

  it('take those of Stories Plus with it', () => {
    const onSelectGradient = show(plus());
    const extra = within(screen.getByTestId('plus-backgrounds')).getAllByRole(
      'button',
    );

    expect(extra).toHaveLength(PLUS_BACKGROUNDS.length);
    fireEvent.click(extra[0]);
    expect(onSelectGradient).toHaveBeenCalledWith(PLUS_BACKGROUNDS[0]);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('keep the free ones without it, with the others closed', () => {
    const onSelectGradient = show(plus({ has: false }));
    const extra = within(screen.getByTestId('plus-backgrounds')).getAllByRole(
      'button',
    );
    for (const button of extra) expect(button).toBeDisabled();
    expect(screen.getByText(NOTE)).toBeInTheDocument();

    expect(extra[2]).toHaveAccessibleName('Fondo de Historias Plus 3');
    // Each background has a name of its own, and none begins with another's.
    expect(screen.getByRole('button', { name: 'Fondo 3' })).toBeInTheDocument();

    const free = screen.getAllByRole('button', { name: /^Fondo \d+$/ });
    expect(free).toHaveLength(GRADIENTS.length);
    fireEvent.click(free[0]);
    expect(onSelectGradient).toHaveBeenCalledWith(GRADIENTS[0]);
  });

  it('are the free ones only over a post or a Frame', () => {
    show();
    expect(screen.queryByTestId('plus-backgrounds')).not.toBeInTheDocument();
  });

  it('are each told from a colour by the way they are written', () => {
    for (const style of PLUS_BACKGROUNDS) {
      expect(style).toMatch(/^(linear|radial)-gradient\(/);
    }
  });
});

describe('the fonts of a story', () => {
  const show = (options?: StoryPlusOptions) => {
    const setTextFont = vi.fn();
    renderWithProviders(
      <StoryComposerTextChrome
        textTakeover="create"
        selectedElementId={null}
        textColor="#ffffff"
        textStyle="classic"
        textAlign="center"
        textFont="Outfit"
        textFontSize={24}
        textLetterSpacing={0}
        textWidth={0}
        exitTextTakeover={vi.fn()}
        setTextColor={vi.fn()}
        setTextGradientColors={vi.fn()}
        setTextStyle={vi.fn()}
        setTextAlign={vi.fn()}
        setTextFont={setTextFont}
        setTextFontSize={vi.fn()}
        setTextLetterSpacing={vi.fn()}
        setTextWidth={vi.fn()}
        updateElement={vi.fn()}
        plus={options}
      />,
      { lng: 'es' },
    );
    return setTextFont;
  };

  it('take those of Stories Plus with it', () => {
    const setTextFont = show(plus());
    fireEvent.click(screen.getByRole('button', { name: 'Bungee' }));
    expect(setTextFont).toHaveBeenCalledWith('Bungee Inline');
    expect(toast).not.toHaveBeenCalled();
  });

  it('keep the free ones without it; the others say which plans they come with', () => {
    const setTextFont = show(plus({ has: false }));

    for (const font of PLUS_FONTS) {
      fireEvent.click(
        screen.getByRole('button', {
          name: `${font.label}, con Historias Plus`,
        }),
      );
    }
    expect(setTextFont).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith(NOTE, expect.anything());

    for (const font of FONTS) {
      fireEvent.click(screen.getByRole('button', { name: font.label }));
      expect(setTextFont).toHaveBeenLastCalledWith(font.name);
    }
  });

  it('are the free ones only while the server has not answered', () => {
    show(plus({ has: false, known: false }));
    expect(screen.queryByText('Bungee')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Outfit' })).toBeInTheDocument();
  });

  it('are the free ones only over a post or a Frame', () => {
    show();
    expect(screen.queryByText('Bungee')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Outfit' })).toBeInTheDocument();
  });
});
