import {
  Bell,
  Download,
  Info,
  type LucideIcon,
  Scale,
  SlidersHorizontal,
} from 'lucide-react';

export const PRINCIPLES = [
  'control',
  'transparency',
  'no_suppression',
  'moderation',
  'data',
] as const;

/** The icon of each principle: that of the place of the app that shows it. */
export const PRINCIPLE_ICONS: Record<(typeof PRINCIPLES)[number], LucideIcon> =
  {
    control: SlidersHorizontal,
    transparency: Info,
    no_suppression: Bell,
    moderation: Scale,
    data: Download,
  };
