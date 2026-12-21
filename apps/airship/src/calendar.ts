import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  type CalendarAddedPayload,
  type CalendarEntry,
  type CalendarEvent,
  type CalendarEventInput,
  type CalendarOnceChange,
  type CalendarPage,
  type CalendarWhen,
  type ListedPatrol,
  type ListedPatrolRun,
  MAX_CALENDAR_DAYS,
  MAX_CALENDAR_EVENTS,
  MAX_REPEATING_EVENTS,
  repeatProblem,
  type Schedule,
} from '@crystal-bridge/protocol';
import { recurrenceOf } from '@crystal-bridge/schedule';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Patrol that sets out this many times within a day is named in `frequent`, and its times aren't listed. */
const FREQUENT = 8;
/** The most times one item puts on a page: a Patrol just short of frequent, over the longest page, with room. */
const MAX_TIMES = FREQUENT * (MAX_CALENDAR_DAYS + 2);
/** How many expansions are kept: a few months' pages for a few hundred repeating items. */
const CACHE_MAX = 2000;
/** How long one page may spend working out repeats. The hub does this on the thread that serves everything else. */
const PAGE_MS = 200;

/** Why an event wasn't saved, for the caller to say. */
export type CalendarRefusal = { refused: string };

/** The store's Calendar events (docs/CALENDAR.md), on the store's own database. */
export interface Calendar {
  /** Writes an event a Quest added, unless its id is taken or the Calendar is full. Part of `appendEvent`'s transaction. */
  recordCalendarAdded(
    added: CalendarAddedPayload & { node: string; session: string; ts: number },
  ): CalendarRefusal | undefined;
  addCalendarEvent(node: string, event: CalendarEventInput, now: number): CalendarEvent | CalendarRefusal;
  /** Saves over an event, every time of it; undefined when the Kingdom has none with the id. */
  saveCalendarEvent(
    node: string,
    id: string,
    event: CalendarEventInput,
    now: number,
  ): CalendarEvent | CalendarRefusal | undefined;
  /** Takes one time out of a repeating event, putting `change.event` in its place when given. */
  changeCalendarOnce(
    node: string,
    id: string,
    change: CalendarOnceChange,
    now: number,
  ): { ok: true } | CalendarRefusal | undefined;
  deleteCalendarEvent(node: string, id: string): boolean;
  /** What a Kingdom's events put on the Calendar from `from` until `to`, and those events. */
  calendarEvents(node: string, from: number, to: number, budget?: PageBudget): Pick<CalendarPage, 'entries' | 'events'>;
  /** Part of the store's `forgetNode`. */
  forgetCalendar(node: string): void;
}

interface Row {
  id: string;
  title: string;
  notes: string;
  project: string | null;
  colour: CalendarEvent['colour'] | null;
  at: string;
  added_by: 'quest' | 'you';
  session: string | null;
  created: number;
  updated: number;
}

function toEvent(row: Row): CalendarEvent {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    ...(row.project === null ? {} : { project: row.project }),
    ...(row.colour === null ? {} : { colour: row.colour }),
    when: JSON.parse(row.at) as CalendarWhen,
    by: row.added_by,
    ...(row.session === null ? {} : { session: row.session }),
    created: row.created,
    updated: row.updated,
  };
}

/** The schedule whose times are an event's starts. All-day ones are worked out in UTC, where a day is always a day. */
function scheduleOf(when: CalendarWhen): Schedule {
  const start = 'date' in when ? `${when.date}T00:00` : when.start;
  const timezone = 'date' in when ? 'UTC' : when.timezone;
  if (!when.rule) return { once: start, timezone };
  return { rule: when.rule, start, timezone, ...(when.except ? { except: when.except } : {}) };
}

const lengthOf = (when: CalendarWhen): number => ('date' in when ? when.days * DAY_MS : when.minutes * 60_000);

/** What a page has left to spend on working out repeats, shared by everything on it. */
export interface PageBudget {
  leftMs: number;
  /** Something was left out for want of time. */
  partial: boolean;
}
export const pageBudget = (): PageBudget => ({ leftMs: PAGE_MS, partial: false });

const cache = new Map<string, number[]>();

/**
 * A schedule's times from `from` until `to`, at most `max`; none for one that can't be worked out. Kept, as a page is
 * read again whenever anything on it changes and the same rule over the same days always gives the same times. With the
 * budget spent, only the ones already kept are given, so each read of a crowded page gets further.
 */
export function timesBetween(
  schedule: Schedule,
  from: number,
  to: number,
  max = MAX_TIMES,
  budget?: PageBudget,
): number[] {
  const times: number[] = [];
  // Worked out faster than it's looked up, and a full Calendar has enough of these to push everything else out.
  const kept = !('once' in schedule);
  const key = kept ? JSON.stringify([schedule, from, to, max]) : '';
  if (kept) {
    const known = cache.get(key);
    if (known) return known;
    if (budget && budget.leftMs <= 0) {
      budget.partial = true;
      return times;
    }
  }
  const began = performance.now();
  try {
    const recurrence = recurrenceOf(schedule);
    let after = from - 1;
    while (typeof recurrence !== 'string' && times.length < max) {
      const next = recurrence.next(after);
      if (next === undefined || next >= to) break;
      times.push(next);
      after = next;
    }
  } catch {
    // A rule too rare to find its next time: it has none here.
  }
  if (budget) budget.leftMs -= performance.now() - began;
  if (kept) {
    // The oldest goes, so one crowded Calendar doesn't empty it for the rest.
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, times);
  }
  return times;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** The day a time falls on in a zone, `2026-12-21`. */
function dayAt(time: number, timezone: string): string {
  let format = dayFormats.get(timezone);
  if (!format) {
    // Swedish writes ISO's order.
    format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short' });
    dayFormats.set(timezone, format);
  }
  return format.format(time);
}

/** What one event puts on the Calendar from `from` until `to`, an event under way at `from` included. */
export function eventEntries(event: CalendarEvent, from: number, to: number, budget?: PageBudget): CalendarEntry[] {
  const { when } = event;
  const length = lengthOf(when);
  const allDay = 'date' in when;
  // An all-day event is worked out in UTC but means the reader's days, up to 14 hours either side.
  const slack = allDay ? DAY_MS : 0;
  const times = timesBetween(scheduleOf(when), from - length - slack + 1, to + slack, MAX_TIMES, budget);
  return times.map((time): CalendarEntry => {
    // Every time is at the event's own time of day, and `at` says so even on the day daylight saving skips it and it's
    // an hour later: that's the time the rule gives, and the one `except` takes out.
    const at = allDay ? dayAt(time, 'UTC') : `${dayAt(time, when.timezone)}${when.start.slice(10)}`;
    return {
      key: `event:${event.id}:${at}`,
      source: 'events',
      title: event.title,
      ...(event.colour ? { colour: event.colour } : {}),
      ...(event.project ? { project: event.project } : {}),
      event: event.id,
      at,
      ...(allDay ? { date: at, days: when.days } : { start: time, end: time + length }),
    };
  });
}

/**
 * Whether the hub may work a Patrol's times out itself. Its Kingdom takes richer rules than an event may have, some slow
 * enough to stall the hub for everyone, so for those only the next run the Kingdom names is shown.
 */
function workable(schedule: Schedule): boolean {
  if (!('rule' in schedule)) return true;
  const parts = schedule.rule
    .trim()
    .replace(/^RRULE:/i, '')
    .toUpperCase()
    .split(';')
    .filter(Boolean);
  const plain = parts.map((part) => part.replace(/^FREQ=(HOURLY|MINUTELY)$/, 'FREQ=DAILY'));
  // Every so many hours or minutes is cheap on its own, and not when it has to search for the ones it may run in.
  if (plain.join() !== parts.join())
    return !parts.some((part) => part.startsWith('BY')) && !repeatProblem(plain.join(';'));
  let perDay = 1;
  const days = parts.filter((part) => {
    const time = /^(BYHOUR|BYMINUTE)=([\d,]+)$/.exec(part);
    if (time) perDay *= time[2]!.split(',').length;
    return !time;
  });
  return perDay <= 24 && !repeatProblem(days.join(';'));
}

/**
 * What a Kingdom's Patrols put on the Calendar: the runs the hub still has, and the times each will set out from now.
 * One that sets out many times a day is named in `frequent` instead.
 */
export function patrolEntries(
  patrols: readonly ListedPatrol[],
  runsOf: (patrol: string) => readonly ListedPatrolRun[],
  from: number,
  to: number,
  now: number,
  budget?: PageBudget,
): Pick<CalendarPage, 'entries' | 'frequent'> {
  const entries: CalendarEntry[] = [];
  const frequent: CalendarPage['frequent'] = [];
  for (const patrol of patrols) {
    const title = patrol.manifest?.name ?? patrol.id;
    const project = patrol.manifest?.quest?.project;
    const shared = { source: 'patrols', title, ...(project ? { project } : {}), patrol: patrol.id };
    for (const run of runsOf(patrol.id)) {
      if (run.startedAt < from || run.startedAt >= to) continue;
      entries.push({
        ...shared,
        key: `run:${run.id}`,
        start: run.startedAt,
        run: run.id,
        outcome: run.outcome,
        ...(run.session ? { session: run.session } : {}),
      });
    }
    if (!patrol.manifest || patrol.paused || to <= now) continue;
    const { schedule } = patrol.manifest;
    let times: number[];
    if (workable(schedule)) {
      // From the start of the day rather than now, so a page read all day is worked out once.
      const ahead = Math.max(from, now - (now % DAY_MS));
      const often = (some: number[]) => some.some((time, index) => some[index + FREQUENT - 1]! - time < DAY_MS);
      // A few first: one every minute shows itself at once, and all its times would take a second.
      times = timesBetween(schedule, ahead, to, FREQUENT, budget);
      if (times.length === FREQUENT && !often(times)) times = timesBetween(schedule, ahead, to, MAX_TIMES, budget);
      if (often(times)) {
        frequent.push({ patrol: patrol.id, title });
        continue;
      }
    } else {
      const next = patrol.nextRunAt;
      times = next !== undefined && next >= from && next < to ? [next] : [];
    }
    for (const time of times)
      if (time >= now) entries.push({ ...shared, key: `patrol:${patrol.id}:${time}`, start: time });
  }
  return { entries, frequent };
}

export function openCalendar(db: Database.Database): Calendar {
  const columns = 'id, title, notes, project, colour, at, added_by, session, created, updated';
  const insert = db.prepare(
    `INSERT OR IGNORE INTO calendar_events (node, ${columns}, repeats)
     VALUES (@node, @id, @title, @notes, @project, @colour, @at, @by, @session, @now, @now, @repeats)`,
  );
  const one = db.prepare(`SELECT ${columns} FROM calendar_events WHERE node = ? AND id = ?`);
  const list = db.prepare(`SELECT ${columns} FROM calendar_events WHERE node = ? ORDER BY created, id`);
  const counts = db.prepare(
    `SELECT COUNT(*) AS total, COALESCE(SUM(repeats), 0) AS repeating FROM calendar_events WHERE node = ? AND id != ?`,
  );
  const update = db.prepare(
    `UPDATE calendar_events SET title = @title, notes = @notes, project = @project, colour = @colour, at = @at,
       repeats = @repeats, updated = @now WHERE node = @node AND id = @id`,
  );
  const remove = db.prepare(`DELETE FROM calendar_events WHERE node = ? AND id = ?`);
  const forget = db.prepare(`DELETE FROM calendar_events WHERE node = ?`);

  const get = (node: string, id: string): CalendarEvent | undefined => {
    const row = one.get(node, id) as Row | undefined;
    return row && toEvent(row);
  };
  /** Why an event can't be saved: a full Calendar, or a rule that never comes round. */
  const refusal = (node: string, id: string, event: CalendarEventInput): string | undefined => {
    const { total, repeating } = counts.get(node, id) as { total: number; repeating: number };
    if (total >= MAX_CALENDAR_EVENTS)
      return `a Calendar keeps at most ${MAX_CALENDAR_EVENTS} events; delete some first`;
    if (event.when.rule && repeating >= MAX_REPEATING_EVENTS)
      return `a Calendar keeps at most ${MAX_REPEATING_EVENTS} repeating events; delete some first`;
    const recurrence = recurrenceOf(scheduleOf(event.when));
    return typeof recurrence === 'string' ? recurrence.replace(/^schedule: /, '') : undefined;
  };
  const values = (node: string, id: string, event: CalendarEventInput, now: number) => ({
    node,
    id,
    title: event.title,
    notes: event.notes,
    project: event.project ?? null,
    colour: event.colour ?? null,
    at: JSON.stringify(event.when),
    repeats: event.when.rule ? 1 : 0,
    now,
  });

  const add = (node: string, event: CalendarEventInput, now: number): CalendarEvent | CalendarRefusal => {
    const id = randomUUID();
    const refused = refusal(node, id, event);
    if (refused) return { refused };
    insert.run({ ...values(node, id, event, now), by: 'you', session: null });
    return get(node, id)!;
  };

  const changeOnce = db.transaction((node: string, id: string, change: CalendarOnceChange, now: number) => {
    const event = get(node, id);
    if (!event) return undefined;
    const { when } = event;
    if (!when.rule) return { refused: 'that event doesn’t repeat' };
    // Two days either side of it cover any zone. A page left open can ask for a time that has since been changed.
    const near = Date.parse(`${change.at.slice(0, 10)}T00:00Z`);
    if (!eventEntries(event, near - 2 * DAY_MS, near + 3 * DAY_MS).some((entry) => entry.at === change.at))
      return { refused: 'the event is no longer at that time' };
    const except = [...new Set([...(when.except ?? []), change.at])];
    if (except.length > 366) return { refused: 'too many of its times are skipped; end it and start a new one' };
    const left = { ...event, when: { ...when, except } as CalendarWhen };
    // Its last time gone, the series has nothing left to show.
    if (typeof recurrenceOf(scheduleOf(left.when)) === 'string') remove.run(node, id);
    else update.run(values(node, id, left, now));
    if (!change.event) return { ok: true as const };
    const added = add(node, change.event, now);
    // Thrown, so the time isn't taken out with nothing in its place.
    if ('refused' in added) throw new Refused(added.refused);
    return { ok: true as const };
  });

  return {
    recordCalendarAdded({ node, session, ts, id, ...event }) {
      const refused = refusal(node, id, event);
      if (refused) return { refused };
      insert.run({ ...values(node, id, event, ts), by: 'quest', session });
      return undefined;
    },
    addCalendarEvent: add,
    saveCalendarEvent(node, id, event, now) {
      if (!get(node, id)) return undefined;
      const refused = refusal(node, id, event);
      if (refused) return { refused };
      update.run(values(node, id, event, now));
      return get(node, id);
    },
    changeCalendarOnce(node, id, change, now) {
      try {
        return changeOnce(node, id, change, now);
      } catch (error) {
        if (error instanceof Refused) return { refused: error.message };
        throw error;
      }
    },
    deleteCalendarEvent: (node, id) => remove.run(node, id).changes > 0,
    calendarEvents(node, from, to, budget) {
      const entries: CalendarEntry[] = [];
      const events: CalendarEvent[] = [];
      for (const event of (list.all(node) as Row[]).map(toEvent)) {
        const own = eventEntries(event, from, to, budget);
        if (own.length === 0) continue;
        entries.push(...own);
        events.push(event);
      }
      return { entries, events };
    },
    forgetCalendar(node) {
      forget.run(node);
    },
  };
}

class Refused extends Error {}
