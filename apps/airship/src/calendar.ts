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
  MAX_CALENDAR_EVENTS,
  MAX_REPEATING_EVENTS,
  type Schedule,
} from '@crystal-bridge/protocol';
import { recurrenceOf } from '@crystal-bridge/schedule';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Patrol that sets out this many times within a day is named once a day instead. */
const FREQUENT = 8;
/** The most times one item puts on a page: a daily one over the longest page, with room. */
const MAX_TIMES = 400;
/** How many expansions are kept: a month's page for a few hundred repeating items. */
const CACHE_MAX = 1000;

/** Why an event wasn't saved, for the caller to say. */
export type CalendarRefusal = { refused: string };

/** The store's Calendar events (docs/CALENDAR.md), on the store's own database. */
export interface Calendar {
  /** Writes an event a Quest added, unless its id is taken or the Calendar is full. Part of `appendEvent`'s transaction. */
  recordCalendarAdded(added: CalendarAddedPayload & { node: string; session: string; ts: number }): void;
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
  calendarEvents(node: string, from: number, to: number): Pick<CalendarPage, 'entries' | 'events'>;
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

const cache = new Map<string, number[] | string>();

/**
 * A schedule's times from `from` until `to`, at most `max`, or why it has none. Kept, as a page is read again whenever
 * anything on it changes and the same rule over the same days always gives the same times.
 */
export function timesBetween(schedule: Schedule, from: number, to: number, max = MAX_TIMES): number[] | string {
  const key = JSON.stringify([schedule, from, to, max]);
  const known = cache.get(key);
  if (known !== undefined) return known;
  const recurrence = recurrenceOf(schedule);
  let times: number[] | string = [];
  if (typeof recurrence === 'string') times = recurrence;
  else {
    try {
      let after = from - 1;
      while (times.length < max) {
        const next = recurrence.next(after);
        if (next === undefined || next >= to) break;
        times.push(next);
        after = next;
      }
    } catch (error) {
      times = error instanceof Error ? error.message : String(error);
    }
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, times);
  return times;
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();
/** A time as the wall clock in a zone reads it, `2026-12-21T19:00`: how an event names one of its starts. */
function wallAt(time: number, timezone: string): string {
  let format = wallFormats.get(timezone);
  if (!format) {
    // Swedish writes ISO's order.
    format = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' });
    wallFormats.set(timezone, format);
  }
  return format.format(time).replace(' ', 'T');
}

/** What one event puts on the Calendar from `from` until `to`, an event under way at `from` included. */
export function eventEntries(event: CalendarEvent, from: number, to: number): CalendarEntry[] {
  const { when } = event;
  const length = lengthOf(when);
  const allDay = 'date' in when;
  // An all-day event is worked out in UTC but means the reader's days, up to 14 hours either side.
  const slack = allDay ? DAY_MS : 0;
  const times = timesBetween(scheduleOf(when), from - length - slack + 1, to + slack);
  if (typeof times === 'string') return [];
  return times.map((time): CalendarEntry => {
    const at = allDay ? new Date(time).toISOString().slice(0, 10) : wallAt(time, when.timezone);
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
 * What a Kingdom's Patrols put on the Calendar: the runs the hub still has, and the times each will set out from now.
 * One that sets out many times a day is named in `frequent` instead.
 */
export function patrolEntries(
  patrols: readonly ListedPatrol[],
  runsOf: (patrol: string) => readonly ListedPatrolRun[],
  from: number,
  to: number,
  now: number,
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
    // From the start of a minute, so the same page asked for twice in it is worked out once.
    const ahead = Math.max(from, Math.ceil(now / 60_000) * 60_000);
    const { schedule } = patrol.manifest;
    const first = timesBetween(schedule, ahead, to, FREQUENT);
    if (typeof first === 'string') continue;
    if (first.length === FREQUENT && first.at(-1)! - first[0]! < DAY_MS) {
      frequent.push({ patrol: patrol.id, title });
      continue;
    }
    const times = first.length < FREQUENT ? first : timesBetween(schedule, ahead, to);
    if (typeof times === 'string') continue;
    for (const time of times) entries.push({ ...shared, key: `patrol:${patrol.id}:${time}`, start: time });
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
    if (change.at.includes('T') === 'date' in when) return { refused: 'that isn’t one of the event’s times' };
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
      if (refusal(node, id, event)) return;
      insert.run({ ...values(node, id, event, ts), by: 'quest', session });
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
    calendarEvents(node, from, to) {
      const entries: CalendarEntry[] = [];
      const events: CalendarEvent[] = [];
      for (const event of (list.all(node) as Row[]).map(toEvent)) {
        const own = eventEntries(event, from, to);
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
