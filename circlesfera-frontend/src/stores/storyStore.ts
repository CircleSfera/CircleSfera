import { create } from 'zustand';
import type { Story } from '../types';

interface StoryState {
  isOpen: boolean;
  stories: Story[];
  initialIndex: number;
  // Whether ads may play between one person's stories and the next's.
  between: boolean;
  openStories: (stories: Story[], index?: number, between?: boolean) => void;
  closeStories: () => void;
}

export const useStoryStore = create<StoryState>((set) => ({
  isOpen: false,
  stories: [],
  initialIndex: 0,
  between: false,

  openStories: (stories, index = 0, between = false) => {
    set({
      stories,
      initialIndex: index,
      between,
      isOpen: true,
    });
  },

  closeStories: () => {
    set({
      isOpen: false,
      stories: [],
      initialIndex: 0,
      between: false,
    });
  },
}));
