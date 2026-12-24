import { cleanup, fireEvent, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import FrameOptionsSheet from './FrameOptionsSheet';

vi.mock('framer-motion', async () =>
  (await import('../../test/still-motion')).stillMotion(),
);

type Props = ComponentProps<typeof FrameOptionsSheet>;
const order: string[] = [];

function show(over: Partial<Props> = {}) {
  order.length = 0;
  const step = (name: string) => vi.fn(() => order.push(name));
  const props: Props = {
    isOpen: true,
    isOwner: false,
    onClose: step('close'),
    onEdit: step('edit'),
    onDelete: step('delete'),
    onReport: step('report'),
    onSave: step('save'),
    ...over,
  };
  return { props, ...renderWithProviders(<FrameOptionsSheet {...props} />) };
}
/** The options offered, without the buttons that only close the sheet. */
const options = () =>
  screen
    .getAllByRole('button')
    .map((b) => b.textContent)
    .filter(Boolean);

describe('FrameOptionsSheet', () => {
  beforeEach(() => {
    document.body.style.overflow = '';
  });

  it('offers the collaborator to pin the Frame on its own profile, closing first', () => {
    const onTogglePin = vi.fn(() => order.push('pin'));
    show({ onTogglePin, onLeaveCollaboration: vi.fn() });

    fireEvent.click(
      screen.getByRole('button', { name: 'Pin to your profile' }),
    );
    expect(order).toEqual(['close', 'pin']);
    cleanup();

    show({ onTogglePin, pinned: true });
    expect(
      screen.getByRole('button', { name: 'Unpin from your profile' }),
    ).toBeInTheDocument();
  });

  it('is not there while closed', () => {
    const { container } = show({ isOpen: false });
    expect(container).toBeEmptyDOMElement();
  });

  it('offers a viewer to report and to save', () => {
    show();
    expect(screen.getByText('Options')).toBeInTheDocument();
    expect(options()).toEqual(['Report', 'Save']);
  });

  it('offers to hide the advertiser of an ad, and only of an ad', () => {
    const ad = show({
      onHideAdvertiser: vi.fn(() => order.push('hide')),
      advertiser: 'acme',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Hide ads from acme' }));
    expect(order).toEqual(['close', 'hide']);
    ad.unmount();
    show({ advertiser: 'acme' });
    expect(screen.queryByText(/Hide ads/)).toBeNull();
  });

  it('offers a viewer to see why the Frame is shown, closing first, and never to its owner', () => {
    const viewer = show({ onWhy: vi.fn(() => order.push('why')) });
    expect(options()).toEqual(['Why am I seeing this?', 'Report', 'Save']);
    fireEvent.click(screen.getByText('Why am I seeing this?'));
    expect(order).toEqual(['close', 'why']);
    viewer.unmount();

    show({ isOwner: true, onWhy: vi.fn() });
    expect(options()).not.toContain('Why am I seeing this?');
  });

  it('offers the owner to edit, delete and save, and to promote when that is possible', () => {
    const plain = show({ isOwner: true });
    expect(options()).toEqual(['Edit', 'Delete', 'Save']);
    plain.unmount();

    show({ isOwner: true, onPromote: vi.fn() });
    expect(options()).toEqual(['Promote Post', 'Edit', 'Delete', 'Save']);
  });

  it('offers the owner to archive the frame, and closes the sheet first', () => {
    const onArchive = vi.fn(() => order.push('archive'));
    show({ isOwner: true, onArchive });
    expect(options()).toEqual(['Edit', 'Archive', 'Delete', 'Save']);

    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(order).toEqual(['close', 'archive']);
  });

  it('offers the owner to turn commenting off and hide the like count, closing first', () => {
    show({
      isOwner: true,
      onToggleComments: vi.fn(() => order.push('comments')),
      onToggleLikes: vi.fn(() => order.push('likes')),
    });
    expect(options()).toEqual([
      'Edit',
      'Turn off commenting',
      'Hide like count',
      'Delete',
      'Save',
    ]);

    fireEvent.click(
      screen.getByRole('button', { name: 'Turn off commenting' }),
    );
    expect(order).toEqual(['close', 'comments']);
    order.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Hide like count' }));
    expect(order).toEqual(['close', 'likes']);
  });

  it('offers to turn them back on once they are off', () => {
    show({
      isOwner: true,
      onToggleComments: vi.fn(),
      commentsOff: true,
      onToggleLikes: vi.fn(),
      likesHidden: true,
    });
    expect(options()).toContain('Turn on commenting');
    expect(options()).toContain('Show like count');
  });

  it('does not offer a viewer to archive', () => {
    show({ onArchive: vi.fn() });
    expect(options()).toEqual(['Report', 'Save']);
  });

  it.each([
    ['Report', 'report', false],
    ['Save', 'save', false],
    ['Edit', 'edit', true],
    ['Delete', 'delete', true],
  ])('closes first and then does "%s"', (label, action, isOwner) => {
    show({ isOwner });
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(order).toEqual(['close', action]);
  });

  it('closes first and then opens the promotion', () => {
    const onPromote = vi.fn(() => order.push('promote'));
    show({ isOwner: true, onPromote });
    fireEvent.click(screen.getByRole('button', { name: 'Promote Post' }));
    expect(order).toEqual(['close', 'promote']);
  });

  it('closes from its close button and from the backdrop, without doing anything else', () => {
    const { props } = show();
    const closers = screen.getAllByRole('button', { name: 'Close' });
    expect(closers).toHaveLength(2);

    for (const closer of closers) fireEvent.click(closer);

    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(order).toEqual(['close', 'close']);
  });

  describe('as a sheet over the page', () => {
    it('holds the page still while open and lets it go when closed', () => {
      const { rerender, props, unmount } = show({ presentation: 'default' });
      expect(document.body.style.overflow).toBe('hidden');

      rerender(<FrameOptionsSheet {...props} isOpen={false} />);
      expect(document.body.style.overflow).toBe('unset');

      rerender(<FrameOptionsSheet {...props} isOpen />);
      unmount();
      expect(document.body.style.overflow).toBe('unset');
    });

    it('offers the same options, with a named close button and a backdrop that closes', () => {
      const { props } = show({
        presentation: 'default',
        isOwner: true,
      });
      expect(options()).toEqual(['Edit', 'Delete', 'Save']);

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      // The sheet is drawn on the page itself, above its bars.
      fireEvent.click(
        document.body.querySelector(
          '.fixed.inset-0.bg-black\\/60',
        ) as HTMLElement,
      );
      expect(props.onClose).toHaveBeenCalledTimes(2);
    });
  });

  it('leaves the page alone when it opens inside a frame', () => {
    show();
    expect(document.body.style.overflow).toBe('');
  });

  it('offers to add the frame to one’s story, and closes first', () => {
    const { props } = show({ onAddToStory: vi.fn(() => order.push('story')) });

    expect(options()).toEqual(['Report', 'Add to your story', 'Save']);
    fireEvent.click(screen.getByText('Add to your story'));
    expect(props.onAddToStory).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['close', 'story']);
  });

  it('lets the author offer the Frame’s template, or stop offering it', () => {
    const { props, unmount } = show({
      isOwner: true,
      onToggleTemplate: vi.fn(),
      templateOffered: false,
    });
    fireEvent.click(screen.getByText('Let others use its template'));
    expect(props.onToggleTemplate).toHaveBeenCalled();
    unmount();
    show({ isOwner: true, onToggleTemplate: vi.fn(), templateOffered: true });
    expect(screen.getByText('Stop offering its template')).toBeInTheDocument();
  });

  it('has no template option for a Frame without one', () => {
    show({ isOwner: true });
    expect(screen.queryByText(/its template/)).not.toBeInTheDocument();
  });
});
