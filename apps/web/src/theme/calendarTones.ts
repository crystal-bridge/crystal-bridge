import type { CalendarColour } from '@crystal-bridge/protocol';
import type { IconName } from './icons.js';

/**
 * Colours on the Calendar (docs/THEME.md): the page's, each event colour's, and how each source of entries is drawn.
 * Data, so a fork changes the palette here. Each class is written out whole, so the stylesheet build keeps it.
 */
export const CALENDAR_TONE = {
  bar: 'bg-teal-500',
  text: 'text-teal-700 dark:text-teal-300',
  /** Today's number, and the page's main buttons. */
  today: 'bg-teal-700 text-white',
  action: 'bg-teal-700 text-white hover:bg-teal-800',
} as const;

/** An event at a time (`soft`, with a coloured edge), one for whole days (`solid`), and its colour's name in the form. */
export const EVENT_TONES: Record<CalendarColour, { soft: string; solid: string; swatch: string }> = {
  slate: {
    soft: 'border-slate-500 bg-slate-100 text-slate-950 dark:bg-slate-950 dark:text-slate-100',
    solid: 'bg-slate-700 text-white',
    swatch: 'bg-slate-500',
  },
  red: {
    soft: 'border-red-500 bg-red-100 text-red-950 dark:bg-red-950 dark:text-red-100',
    solid: 'bg-red-700 text-white',
    swatch: 'bg-red-500',
  },
  orange: {
    soft: 'border-orange-500 bg-orange-100 text-orange-950 dark:bg-orange-950 dark:text-orange-100',
    solid: 'bg-orange-700 text-white',
    swatch: 'bg-orange-500',
  },
  amber: {
    soft: 'border-amber-500 bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100',
    solid: 'bg-amber-400 text-amber-950 dark:bg-amber-500',
    swatch: 'bg-amber-500',
  },
  green: {
    soft: 'border-green-500 bg-green-100 text-green-950 dark:bg-green-950 dark:text-green-100',
    solid: 'bg-green-700 text-white',
    swatch: 'bg-green-500',
  },
  teal: {
    soft: 'border-teal-500 bg-teal-100 text-teal-950 dark:bg-teal-950 dark:text-teal-100',
    solid: 'bg-teal-700 text-white',
    swatch: 'bg-teal-500',
  },
  sky: {
    soft: 'border-sky-500 bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100',
    solid: 'bg-sky-700 text-white',
    swatch: 'bg-sky-500',
  },
  violet: {
    soft: 'border-violet-500 bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-100',
    solid: 'bg-violet-600 text-white dark:bg-violet-700',
    swatch: 'bg-violet-500',
  },
  pink: {
    soft: 'border-pink-500 bg-pink-100 text-pink-950 dark:bg-pink-950 dark:text-pink-100',
    solid: 'bg-pink-700 text-white',
    swatch: 'bg-pink-500',
  },
};
/** An event without a colour of its own. */
export const DEFAULT_COLOUR: CalendarColour = 'teal';

/** The sources a page knows, in the filter's order. One it doesn't know is drawn under its own name, in `OTHER_SOURCE`. */
export const SOURCES: Record<string, { icon: IconName; swatch: string; text: string }> = {
  events: { icon: 'calendar', swatch: 'bg-teal-500', text: 'text-teal-700 dark:text-teal-300' },
  patrols: { icon: 'errandPatrol', swatch: 'bg-emerald-500', text: 'text-emerald-800 dark:text-emerald-300' },
};
export const OTHER_SOURCE: { icon: IconName; swatch: string; text: string } = {
  icon: 'markFlag',
  swatch: 'bg-neutral-400',
  text: 'text-neutral-700 dark:text-neutral-300',
};
