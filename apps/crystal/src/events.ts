import {
  CalendarColour,
  CalendarEventInput,
  ErrandProject,
  MAX_EVENT_NOTES,
  QuestTitle,
} from '@crystal-bridge/protocol';
import { dayText, firstEventDay } from '@crystal-bridge/schedule';
import { z } from 'zod';

/**
 * What a Quest gives the `event` tool (docs/CALENDAR.md): flat, so a model gets it right. When it is stays loose here
 * and is checked in `eventFrom`, whose reasons say what to write instead. Strict, so that a guess at a name (`rule`,
 * `end`) is refused and not dropped, with the Quest told the event was added.
 */
export const EventAsk = z.strictObject({
  title: QuestTitle.describe('One line: what it is, e.g. "Certificate expires"'),
  start: z.string().max(40).describe('A time, "2027-01-05T09:30", or a day for a whole-day event, "2027-01-05"'),
  minutes: z.number().optional().describe('With a time: how long. Defaults to 60'),
  days: z.number().optional().describe('With a day: how many. Defaults to 1'),
  timezone: z.string().optional().describe('With a time: an IANA zone. Defaults to this machine’s'),
  repeat: z.string().optional().describe('RFC 5545 parts, daily at the finest, e.g. "FREQ=WEEKLY;BYDAY=MO,TH"'),
  notes: z.string().max(MAX_EVENT_NOTES).optional().describe('Plain text'),
  project: ErrandProject.optional().describe('The folder it is about, for the user to start a session in'),
  colour: CalendarColour.optional(),
});
export type EventAsk = z.infer<typeof EventAsk>;

/** What the tool calls a field that an event has under another name. */
const ASKED_AS: Record<string, string> = { date: 'start', rule: 'repeat' };

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });

/**
 * The event a Quest asked for and when it's on, in words, so the Quest can see what it got wrong; or why it can't be on
 * the Calendar. The hub checks an event again, but only its log hears why it refused one.
 */
export function eventFrom(
  ask: EventAsk,
  timezone: string,
): { ok: true; event: CalendarEventInput; first: string } | { ok: false; reason: string } {
  const { title, minutes, days, repeat, notes, project, colour } = ask;
  // A space is how people write it; anything after the day means a time, so its reason never says to drop it.
  const start = ask.start.trim().replace(/^(\S{10}) +/, '$1T');
  const timed = start.includes('T');
  const needsTime = minutes !== undefined ? 'minutes' : ask.timezone !== undefined ? 'timezone' : undefined;
  if (!timed && needsTime) return { ok: false, reason: `\`${needsTime}\` goes with a \`start\` with a time` };
  if (timed && days !== undefined) return { ok: false, reason: '`days` goes with a `start` that is a day' };
  const rule = repeat === undefined ? {} : { rule: repeat };
  const when = timed
    ? { start, timezone: ask.timezone ?? timezone, minutes: minutes ?? 60, ...rule }
    : { date: start, days: days ?? 1, ...rule };
  // Read by its own half of the union, whose reasons are plain.
  const read = CalendarEventInput.shape.when.options[timed ? 0 : 1].safeParse(when);
  if (!read.success) {
    const [issue] = read.error.issues;
    const field = String(issue?.path[0]);
    return { ok: false, reason: `\`${ASKED_AS[field] ?? field}\`: ${issue?.message}` };
  }
  const first = firstEventDay(read.data);
  if (typeof first === 'string') return { ok: false, reason: first };
  const day = `${WEEKDAY.format(first * 24 * 60 * 60 * 1000)} ${dayText(first)}`;
  const repeats = repeat === undefined ? ', once' : `, repeating ${repeat}`;
  return {
    ok: true,
    event: {
      title,
      notes: notes ?? '',
      ...(project === undefined ? {} : { project }),
      ...(colour === undefined ? {} : { colour }),
      when: read.data,
    },
    first:
      'date' in read.data
        ? `${day}, ${read.data.days === 1 ? 'all day' : `for ${read.data.days} days`}${repeats}`
        : `${day} at ${read.data.start.slice(11)} (${read.data.timezone}), for ${read.data.minutes} minutes${repeats}`,
  };
}
