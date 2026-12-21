import type { CalendarColour, CalendarEvent, CalendarEventInput, CalendarWhen } from '@crystal-bridge/protocol';
import { addDays, DAY_MINUTES, daysBetween } from './calendar.js';
import { WEEKDAYS, type Weekday } from './patrolForm.js';

/** The event form's model: a draft the form edits, and the event it saves. Whether a rule makes sense is the hub's call. */

/** `keep` is a rule the form can't show in full: it's left as it is unless another choice replaces it. */
export type EventRepeat = 'never' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY' | 'keep';

export interface EventDraft {
  title: string;
  notes: string;
  project: string;
  colour: CalendarColour | undefined;
  allDay: boolean;
  /** The first and last day, and the times on them. */
  date: string;
  time: string;
  endDate: string;
  endTime: string;
  timezone: string;
  repeat: EventRepeat;
  interval: number;
  /** Weekly: the days it's on; none means the start's own. */
  days: Weekday[];
  end: 'never' | 'on' | 'after';
  until: string;
  count: number;
  rule: string;
  /** Days taken out of the repeat. Every time of an event is at one time of day, so the day says which. */
  skipped: string[];
}

const WEEKDAY_CODES = new Set<string>(WEEKDAYS.map((day) => day.value));

/** Minutes between two wall-clock times, on the clock: what an event's length means when a change of clocks is in it. */
function minutesBetween(date: string, time: string, endDate: string, endTime: string): number {
  const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  return daysBetween(date, endDate) * DAY_MINUTES + minutes(endTime) - minutes(time);
}

function endOf(date: string, time: string, minutes: number): { endDate: string; endTime: string } {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes;
  const rest = total % DAY_MINUTES;
  const two = (value: number) => String(value).padStart(2, '0');
  return {
    endDate: addDays(date, Math.floor(total / DAY_MINUTES)),
    endTime: `${two(Math.floor(rest / 60))}:${two(rest % 60)}`,
  };
}

/** A new event, at a time on a day, or all day without one. */
export function newEventDraft(date: string, time: string | undefined, timezone: string): EventDraft {
  const start = time ?? '09:00';
  return {
    title: '',
    notes: '',
    project: '',
    colour: undefined,
    allDay: time === undefined,
    date,
    time: start,
    ...endOf(date, start, 60),
    timezone,
    repeat: 'never',
    interval: 1,
    days: [],
    end: 'never',
    until: addDays(date, 90),
    count: 10,
    rule: '',
    skipped: [],
  };
}

function repeatOf(rule: string): Partial<EventDraft> {
  const keep: Partial<EventDraft> = { repeat: 'keep', rule };
  const draft: Partial<EventDraft> = { rule };
  for (const part of rule.split(';')) {
    const [key, value = ''] = part.split('=');
    if (key === 'FREQ' && /^(DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(value)) draft.repeat = value as EventRepeat;
    else if (key === 'INTERVAL' && /^[1-9]\d{0,2}$/.test(value)) draft.interval = Number(value);
    else if (key === 'BYDAY' && /FREQ=WEEKLY/.test(rule) && value.split(',').every((day) => WEEKDAY_CODES.has(day)))
      draft.days = value.split(',') as Weekday[];
    else if (key === 'COUNT' && /^[1-9]\d{0,3}$/.test(value))
      Object.assign(draft, { end: 'after', count: Number(value) });
    else if (key === 'UNTIL' && /^\d{8}$/.test(value))
      Object.assign(draft, { end: 'on', until: `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}` });
    else return keep;
  }
  return draft.repeat ? draft : keep;
}

/** An event as the form edits it: every time of it, or with `at` that one, which stops repeating. */
export function eventDraftOf(event: CalendarEvent, at: string | undefined, zone: string): EventDraft {
  const { when } = event;
  const allDay = 'date' in when;
  const [date, time] = (at ?? (allDay ? when.date : when.start)).split('T') as [string, string | undefined];
  const draft: EventDraft = {
    ...newEventDraft(date, time, allDay ? zone : when.timezone),
    title: event.title,
    notes: event.notes,
    project: event.project ?? '',
    colour: event.colour,
    ...(allDay ? { endDate: addDays(date, when.days - 1) } : endOf(date, time!, when.minutes)),
  };
  if (at || !when.rule) return draft;
  return { ...draft, ...repeatOf(when.rule), skipped: (when.except ?? []).map((one) => one.slice(0, 10)) };
}

function ruleOf(draft: EventDraft): string | undefined {
  if (draft.repeat === 'never') return undefined;
  if (draft.repeat === 'keep') return draft.rule;
  const parts = [`FREQ=${draft.repeat}`];
  if (draft.interval > 1) parts.push(`INTERVAL=${draft.interval}`);
  if (draft.repeat === 'WEEKLY' && draft.days.length > 0)
    parts.push(`BYDAY=${WEEKDAYS.filter((day) => draft.days.includes(day.value)).map((day) => day.value)}`);
  if (draft.end === 'after') parts.push(`COUNT=${draft.count}`);
  if (draft.end === 'on') parts.push(`UNTIL=${draft.until.replaceAll('-', '')}`);
  return parts.join(';');
}

/** The longest an event with times lasts; the hub refuses more. */
const MAX_TIMED_DAYS = 14;

/** What stops a draft being saved, for the form to say. */
export function draftProblem(draft: EventDraft): string | undefined {
  if (!draft.title.trim()) return 'Give it a title.';
  if (
    draft.allDay ? draft.endDate < draft.date : minutesBetween(draft.date, draft.time, draft.endDate, draft.endTime) < 1
  )
    return 'It ends before it starts.';
  if (
    !draft.allDay &&
    minutesBetween(draft.date, draft.time, draft.endDate, draft.endTime) > MAX_TIMED_DAYS * DAY_MINUTES
  )
    return `With times it can last ${MAX_TIMED_DAYS} days at most. Make it all day, or shorter.`;
  return undefined;
}

/** The event a draft saves. */
export function eventOf(draft: EventDraft): CalendarEventInput {
  const rule = ruleOf(draft);
  const repeats = (except: string[]) => (rule ? { rule, ...(except.length > 0 ? { except } : {}) } : {});
  const when: CalendarWhen = draft.allDay
    ? { date: draft.date, days: daysBetween(draft.date, draft.endDate) + 1, ...repeats(draft.skipped) }
    : {
        start: `${draft.date}T${draft.time}`,
        timezone: draft.timezone.trim(),
        minutes: minutesBetween(draft.date, draft.time, draft.endDate, draft.endTime),
        // A new time of day moves the days taken out with it, or they'd come back.
        ...repeats(draft.skipped.map((day) => `${day}T${draft.time}`)),
      };
  const project = draft.project.trim();
  return {
    title: draft.title.trim(),
    notes: draft.notes.trim(),
    ...(project ? { project } : {}),
    ...(draft.colour ? { colour: draft.colour } : {}),
    when,
  };
}

/** Makes an event all day or gives it times, keeping the days it's on. */
export function setAllDay(draft: EventDraft, allDay: boolean): EventDraft {
  // One that ends at midnight isn't on the day that starts then.
  if (allDay && draft.endTime === '00:00' && draft.endDate > draft.date)
    return { ...draft, allDay, endDate: addDays(draft.endDate, -1) };
  if (!allDay && draft.endDate === draft.date && draft.endTime <= draft.time)
    return { ...draft, allDay, ...endOf(draft.date, draft.time, 60) };
  return { ...draft, allDay };
}

/** Moves the start, and the end with it, so an event keeps its length. */
export function moveStart(before: EventDraft, date: string, time: string): EventDraft {
  const moved = daysBetween(before.date, date);
  // A weekly one on its start's own weekday moves to another, and the days taken out go with it, or they'd come back.
  const shift = before.repeat === 'WEEKLY' && before.days.length === 0 ? moved - 7 * Math.round(moved / 7) : 0;
  const draft = shift ? { ...before, skipped: before.skipped.map((day) => addDays(day, shift)) } : before;
  if (draft.allDay)
    return { ...draft, date, time, endDate: addDays(date, Math.max(0, daysBetween(draft.date, draft.endDate))) };
  const minutes = Math.max(1, minutesBetween(draft.date, draft.time, draft.endDate, draft.endTime));
  return { ...draft, date, time, ...endOf(date, time, minutes) };
}

/** An event's repeat in a few words, for its details. */
export function repeatText(when: CalendarWhen): string | undefined {
  if (!when.rule) return undefined;
  const { repeat, interval = 1, days = [], end, until, count } = repeatOf(when.rule);
  if (!repeat || repeat === 'keep') return `Repeats by ${when.rule}`;
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year', never: '' }[repeat];
  const on =
    days.length > 0
      ? ` on ${WEEKDAYS.filter((d) => days.includes(d.value))
          .map((d) => d.label)
          .join(', ')}`
      : '';
  const ends = end === 'after' ? `, ${count} times` : end === 'on' ? `, until ${until}` : '';
  return `Every ${interval === 1 ? unit : `${interval} ${unit}s`}${on}${ends}`;
}
