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
/** How many events a Quest may add in one turn; Crystal refuses the rest, with the reason. */
export const MAX_EVENTS_PER_TURN = 10;
/** The longest stretch one read of the Calendar covers: a month's grid of six weeks, with room. */
export const MAX_CALENDAR_DAYS = 62;

const DAY_MINUTES = 24 * 60;
const date = z.iso.date({ error: 'write a day like 2026-12-25' });
const time = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, {
  error: 'write a date and time like 2026-12-25T09:00',
});
/** The most times a repeat can count to: past this, working out where it has got to takes too long. */
export const MAX_REPEAT_COUNT = 1000;
/**
 * The RRULE parts a repeat may use, each with how its value reads and the longest list. The hub works repeats out on the
 * thread that serves everything, and the parts left out (RSCALE, BYWEEKNO, BYYEARDAY and the like) can take seconds.
 */
const REPEAT_PARTS: Record<string, { value: RegExp; most: number }> = {
  FREQ: { value: /^(DAILY|WEEKLY|MONTHLY|YEARLY)$/, most: 1 },
  INTERVAL: { value: /^[1-9]\d{0,2}$/, most: 1 },
  COUNT: { value: /^[1-9]\d{0,3}$/, most: 1 },
  UNTIL: { value: /^\d{8}(T\d{6}Z?)?$/, most: 1 },
  WKST: { value: /^(MO|TU|WE|TH|FR|SA|SU)$/, most: 1 },
  BYDAY: { value: /^([+-]?[1-9]\d?)?(MO|TU|WE|TH|FR|SA|SU)$/, most: 7 },
  BYMONTHDAY: { value: /^-?([1-9]|[12]\d|3[01])$/, most: 31 },
  BYMONTH: { value: /^([1-9]|1[0-2])$/, most: 12 },
  BYSETPOS: { value: /^-?[1-9]\d?$/, most: 7 },
};

/** What a repeat has that the Calendar doesn't take, or nothing. Each part comes once: a second would override the first. */
export function repeatProblem(rule: string): string | undefined {
  const seen = new Map<string, string>();
  for (const part of rule.split(';')) {
    const [key = '', value = '', ...rest] = part.split('=');
    const known = Object.hasOwn(REPEAT_PARTS, key) ? REPEAT_PARTS[key] : undefined;
    if (!known)
      return `a repeat takes RRULE parts such as FREQ=WEEKLY;BYDAY=TU, from ${Object.keys(REPEAT_PARTS).join(', ')}`;
    if (seen.has(key)) return `a repeat gives ${key} once`;
    const list = value.split(',');
    if (rest.length > 0 || list.length > known.most || !list.every((one) => known.value.test(one)))
      return key === 'FREQ'
        ? 'an event repeats daily, weekly, monthly or yearly, at its own time of day'
        : `a repeat can't have ${part}`;
    seen.set(key, value);
  }
  if (!seen.has('FREQ')) return 'a repeat needs FREQ, such as FREQ=WEEKLY';
  if (Number(seen.get('COUNT') ?? 1) > MAX_REPEAT_COUNT)
    return `a repeat counts to ${MAX_REPEAT_COUNT} at most; give it an UNTIL date, or no end`;
  return undefined;
}

const rule = z
  .string()
  .max(300)
  .superRefine((text, context) => {
    const problem = repeatProblem(text);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });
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
  /** Patrols that set out too often to list each time. */
  frequent: z.array(z.object({ patrol: PatrolId, title: z.string() })),
  /** Some repeats aren't worked out yet, to keep the answer quick: reading the same stretch again gives more of them. */
  partial: z.literal(true).optional(),
});
export type CalendarPage = z.infer<typeof CalendarPage>;

/** Hub -> every client: a Kingdom's events changed, so a page showing its Calendar reads it again. */
export const CalendarChangedFrame = z.object({ kind: z.literal('calendar-changed'), node: z.string() });
export type CalendarChangedFrame = z.infer<typeof CalendarChangedFrame>;
