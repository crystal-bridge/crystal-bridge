import { z } from 'zod';
import { QuestTitle } from './envelope.js';
import { ErrandProject } from './errands.js';
import { PatrolId } from './patrols.js';

/**
 * A Kingdom's Calendar (docs/CALENDAR.md). Events are the hub's own, made by hand or by a Quest. Everything else on the
 * Calendar comes from what a Kingdom already has, such as its Patrols, and is worked out when a page asks.
 */

/** The longest notes an event carries. */
export const MAX_EVENT_NOTES = 8000;
/** The most events a Kingdom's Calendar keeps, and how many of those may repeat: each one costs the hub time to expand. */
export const MAX_CALENDAR_EVENTS = 2000;
export const MAX_REPEATING_EVENTS = 200;
/** The most times a repeat counts to: it's followed from its start. */
export const MAX_REPEAT_COUNT = 1000;
/** How many events a Quest may add in one turn; Crystal refuses the rest, with the reason. */
export const MAX_EVENTS_PER_TURN = 10;
/** The longest stretch one read of the Calendar covers: a month's grid of six weeks, with room. */
export const MAX_CALENDAR_DAYS = 62;

const DAY_MINUTES = 24 * 60;
/** From 1900 on: a repeat that counts is followed from its start, a day at a time. */
const recent = [(text: string) => text >= '1900', { error: 'an event starts in 1900 or later' }] as const;
const date = z.iso.date({ error: 'write a day like 2026-12-25' }).refine(...recent);
const time = z
  .string()
  .refine((text) => /T([01]\d|2[0-3]):[0-5]\d$/.test(text) && z.iso.date().safeParse(text.slice(0, -6)).success, {
    error: 'write a date and time like 2026-12-25T09:00',
  })
  .refine(...recent);
/** RFC 5545 parts. Which ones a repeat may use is the hub's to say (`repeatOf` in `packages/schedule`), with its reason. */
const rule = z
  .string()
  .max(300)
  .regex(/^[A-Z0-9=;,+-]+$/, { error: 'a repeat gives RRULE parts, such as FREQ=WEEKLY;BYDAY=TU' });
const timezone = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (zone) => {
      try {
        return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }));
      } catch {
        return false;
      }
    },
    { error: 'not a time zone; use an IANA name such as America/Chicago' },
  );

/** When an event is. A timed one means a wall-clock time in its zone; an all-day one is its days wherever you are. */
export const CalendarWhen = z.union([
  z.strictObject({
    start: time,
    timezone,
    /** How long, on the clock: 22:00 for 480 minutes ends at 06:00 whatever the clocks do that night. */
    minutes: z
      .number()
      .int()
      .min(1)
      .max(14 * DAY_MINUTES),
    rule: rule.optional(),
    /** Starts the rule gives that are skipped. */
    except: z.array(time).max(366).optional(),
  }),
  z.strictObject({
    date,
    days: z.number().int().min(1).max(60).default(1),
    rule: rule.optional(),
    except: z.array(date).max(366).optional(),
  }),
]);
export type CalendarWhen = z.infer<typeof CalendarWhen>;

/** An event's colour, by name: the app's theme says what each looks like. */
export const CalendarColour = z.enum(['slate', 'red', 'orange', 'amber', 'green', 'teal', 'sky', 'violet', 'pink']);
export type CalendarColour = z.infer<typeof CalendarColour>;

/** Client -> hub (REST): an event as made or saved. */
export const CalendarEventInput = z.object({
  title: QuestTitle,
  notes: z.string().max(MAX_EVENT_NOTES).default(''),
  /** A folder on the Kingdom, which the event offers to start a Quest in. */
  project: ErrandProject.optional(),
  colour: CalendarColour.optional(),
  when: CalendarWhen,
});
export type CalendarEventInput = z.infer<typeof CalendarEventInput>;

/** Node -> hub, `calendar.added`: an event a Quest added with Crystal's `event` tool. Crystal picks the id. */
export const CalendarAddedPayload = CalendarEventInput.extend({ id: z.uuid() });
export type CalendarAddedPayload = z.infer<typeof CalendarAddedPayload>;

/** An event as the hub keeps it. */
export const CalendarEvent = CalendarEventInput.extend({
  id: z.uuid(),
  by: z.enum(['quest', 'you']),
  /** The Quest that added it. */
  session: z.uuid().optional(),
  created: z.number().int(),
  updated: z.number().int(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

/**
 * Client -> hub (REST): change one time of a repeating event. It leaves the series, and `event` takes its place when
 * given.
 */
export const CalendarOnceChange = z.object({
  /** The start or day the rule gives, as an entry's `at` has it. */
  at: z.union([time, date]),
  event: CalendarEventInput.optional(),
});
export type CalendarOnceChange = z.infer<typeof CalendarOnceChange>;

/**
 * One thing on the Calendar. `source` is what put it there and is open, so a new source is additive: a page that
 * doesn't know one shows its title and time.
 */
export const CalendarEntry = z.object({
  /** Unique in one answer. */
  key: z.string(),
  source: z.string().regex(/^[a-z][a-z-]{0,31}$/),
  title: z.string(),
  colour: CalendarColour.optional(),
  project: z.string().optional(),
  /** Epoch milliseconds, for an entry at a time; an entry without `end` is a moment. */
  start: z.number().int().optional(),
  end: z.number().int().optional(),
  /** The first day and how many, for an all-day entry. */
  date: date.optional(),
  days: z.number().int().optional(),
  /** `events`: the event, and which of its times this is, as `CalendarOnceChange` takes it. */
  event: z.uuid().optional(),
  at: z.string().optional(),
  /** `patrols`: the Patrol, and for a run that set out (or didn't), the run and how it ended. */
  patrol: PatrolId.optional(),
  run: z.uuid().optional(),
  outcome: z.string().optional(),
  session: z.uuid().optional(),
});
export type CalendarEntry = z.infer<typeof CalendarEntry>;

/** Hub -> client (REST): a stretch of a Kingdom's Calendar. */
export const CalendarPage = z.object({
  entries: z.array(CalendarEntry),
  /** The events those entries came from, for the page to show and edit. */
  events: z.array(CalendarEvent),
  /** Patrols with too many runs in a day to list: their ordinary runs there, or their times to come, are left out. */
  frequent: z.array(z.object({ patrol: PatrolId, title: z.string() })),
});
export type CalendarPage = z.infer<typeof CalendarPage>;

/** Hub -> every client: a Kingdom's events changed, so a page showing its Calendar reads it again. */
export const CalendarChangedFrame = z.object({ kind: z.literal('calendar-changed'), node: z.string() });
export type CalendarChangedFrame = z.infer<typeof CalendarChangedFrame>;
