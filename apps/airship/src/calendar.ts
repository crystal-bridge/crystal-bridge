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
  type Schedule,
} from '@crystal-bridge/protocol';
import {
  dayNumber,
  dayText,
  firstDay,
  instantAt,
  recurrenceOf,
  type Repeat,
  repeatDays,
  repeatOf,
} from '@crystal-bridge/schedule';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Patrol that sets out this many times within a day has the time it does so left off the page. */
const FREQUENT = 8;
/** Short of a whole day, which has an hour less when the clocks go forward. */
const WITHIN_MS = 22 * 60 * 60 * 1000;
/** The most times one Patrol puts on a page: just short of frequent, over the longest page, with room. */
const MAX_TIMES = FREQUENT * (MAX_CALENDAR_DAYS + 2);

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

/** An event's repeat with the day it starts, or why it can't be followed. */
function seriesOf(when: CalendarWhen): { repeat: Repeat; start: number; skipped: Set<number> } | string {
  const start = dayNumber('date' in when ? when.date : when.start.slice(0, 10));
  if (start === undefined) return `${'date' in when ? when.date : when.start} is no day`;
  // Every time of an event is at its one time of day, so the day says which; an `except` for another time is no time.
  const skipped = (when.except ?? []).filter((one) => 'date' in when || one.slice(10) === when.start.slice(10));
  const repeat = repeatOf(when.rule ?? 'FREQ=DAILY;COUNT=1');
  if (typeof repeat === 'string') return repeat;
  return { repeat, start, skipped: new Set(skipped.map((one) => dayNumber(one.slice(0, 10))!)) };
}

/** The days an event starts on from `from` until `to`. */
function startDays(when: CalendarWhen, from: number, to: number): number[] {
  const series = seriesOf(when);
  if (typeof series === 'string') return [];
  return repeatDays(series.repeat, series.start, from, to).filter((day) => !series.skipped.has(day));
}

/** Why an event is never on, or nothing for one that is. */
function neverFalls(when: CalendarWhen): string | undefined {
  const series = seriesOf(when);
  if (typeof series === 'string') return series;
  if (firstDay(series.repeat, series.start, series.skipped) !== undefined) return undefined;
  return 'that repeat never comes round, or not for decades';
}

/** The day in UTC a time falls on, counted as `dayNumber` does. */
const dayOf = (time: number) => Math.floor(time / DAY_MS);

/** What one event puts on the Calendar from `from` until `to`, an event under way at `from` included. */
export function eventEntries(event: CalendarEvent, from: number, to: number): CalendarEntry[] {
  const { when } = event;
  const shared = {
    source: 'events',
    title: event.title,
    ...(event.colour ? { colour: event.colour } : {}),
    ...(event.project ? { project: event.project } : {}),
    event: event.id,
  };
  // A day either side, as a zone's days start up to 14 hours from UTC's.
  const [first, last] = [dayOf(from) - 1, dayOf(to) + 2];
  if ('date' in when)
    // The reader's own days, so what's on the days about the page is given too.
    return startDays(when, first - when.days + 1, last).map((day) => {
      const at = dayText(day);
      return { ...shared, key: `event:${event.id}:${at}`, at, date: at, days: when.days };
    });
  const clock = when.start.slice(10);
  const length = when.minutes * 60_000;
  return startDays(when, first - Math.ceil(length / DAY_MS), last).flatMap((day) => {
    // `at` is the time the rule gives, even on the day daylight saving skips it and it's an hour later.
    const at = `${dayText(day)}${clock}`;
    const start = instantAt(at, when.timezone);
    const ends = new Date(Date.parse(`${at}Z`) + length).toISOString().slice(0, 16);
    // A short one the clocks skip would end before it starts.
    const wallEnd = instantAt(ends, when.timezone);
    const end = wallEnd > start ? wallEnd : start + length;
    if (start >= to || end <= from) return [];
    return [{ ...shared, key: `event:${event.id}:${at}`, at, start, end }];
  });
}

/** Which of some times, in order, are among so many within a day as makes a Patrol frequent. */
function crowded(times: readonly number[]): Set<number> {
  const found = new Set<number>();
  times.forEach((time, index) => {
    const last = times[index + FREQUENT - 1];
    if (last !== undefined && last - time < WITHIN_MS)
      for (const one of times.slice(index, index + FREQUENT)) found.add(one);
  });
  return found;
}

/** A cron's or a single time's times from `from` until `to`. */
function cronTimes(schedule: Schedule, from: number, to: number): number[] {
  const times: number[] = [];
  const recurrence = recurrenceOf(schedule);
  let after = from - 1;
  while (typeof recurrence !== 'string' && times.length < MAX_TIMES) {
    const next = recurrence.next(after);
    if (next === undefined || next >= to) break;
    times.push(next);
    after = next;
  }
  return times;
}

/**
 * A Patrol's times from `from` until `to`, or nothing for a rule the hub doesn't work out. A Patrol takes any RRULE, and
 * its Kingdom has a library for them, but some are slow enough there to stall the hub for everyone.
 */
function patrolTimes(schedule: Schedule, from: number, to: number): number[] | undefined {
  if (!('rule' in schedule)) return cronTimes(schedule, from, to);
  const { timezone } = schedule;
  const clocks: Record<string, number[]> = {};
  const rest = schedule.rule
    .trim()
    .replace(/^RRULE:/i, '')
    .toUpperCase()
    .split(';')
    .filter((part) => {
      const [, key, list] = /^(BYHOUR|BYMINUTE)=(\d{1,2}(?:,\d{1,2})*)$/.exec(part) ?? [];
      if (key && list && !clocks[key]) clocks[key] = [...new Set(list.split(',').map(Number))];
      return part !== '' && !(key && list);
    });
  // Every so many hours or minutes from the start, which is every one of them when that's many a day.
  const step = /^FREQ=(HOURLY|MINUTELY)$/.exec(rest[0] ?? '');
  const every = /^INTERVAL=([1-9]\d{0,4})$/.exec(rest[1] ?? 'INTERVAL=1');
  const start = Date.parse(`${schedule.start.slice(0, 16)}Z`);
  if (Number.isNaN(start) || !zoneKnown(timezone)) return undefined;
  const instants = (walls: number[]) =>
    [...new Set(walls.map((wall) => instantAt(new Date(wall).toISOString().slice(0, 16), timezone)))]
      .sort((a, b) => a - b)
      .filter((time) => time >= from && time < to);
  const skips = new Set(schedule.except ?? []);
  const kept = (wall: number) => {
    const text = new Date(wall).toISOString();
    return !skips.has(text.slice(0, 10)) && !skips.has(text.slice(0, 16)) && !skips.has(text.slice(0, 19));
  };
  if (step && every && rest.length <= 2 && Object.keys(clocks).length === 0) {
    const ms = Number(every[1]) * (step[1] === 'HOURLY' ? 60 : 1) * 60_000;
    const walls: number[] = [];
    let wall = start + Math.max(0, Math.floor((from - DAY_MS - start) / ms)) * ms;
    for (; wall < to + DAY_MS && walls.length < MAX_TIMES; wall += ms) if (kept(wall)) walls.push(wall);
    return instants(walls);
  }
  const repeat = repeatOf(rest.join(';'));
  const day = dayNumber(schedule.start.slice(0, 10));
  if (typeof repeat === 'string' || day === undefined) return undefined;
  const hours = clocks.BYHOUR ?? [new Date(start).getUTCHours()];
  const minutes = clocks.BYMINUTE ?? [new Date(start).getUTCMinutes()];
  const several = hours.length * minutes.length;
  // Counting or picking among several times a day isn't counting days; and more than an hourly few is a lot to list.
  if (several > 1 && (repeat.count !== undefined || repeat.positions)) return undefined;
  if (several > 24 || hours.some((hour) => hour > 23) || minutes.some((minute) => minute > 59)) return undefined;
  return instants(
    repeatDays(repeat, day, dayOf(from) - 1, dayOf(to) + 2)
      .flatMap((one) => hours.flatMap((hour) => minutes.map((minute) => one * DAY_MS + (hour * 60 + minute) * 60_000)))
      .filter((wall) => wall >= start && kept(wall)),
  );
}

function zoneKnown(timezone: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: timezone }));
  } catch {
    return false;
  }
}

/**
 * What a Kingdom's Patrols put on the Calendar: the runs the hub still has, and the times each will set out from now.
 * Where one sets out many times in a day, its times to come and its ordinary runs would bury the rest, so they're left
 * out and `frequent` names it.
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
    const runs = runsOf(patrol.id).filter((run) => run.startedAt >= from && run.startedAt < to);
    const buried = crowded(runs.map((run) => run.startedAt).sort((a, b) => a - b));
    for (const run of runs) {
      if (buried.has(run.startedAt) && (run.outcome === 'finished' || run.outcome === 'skipped')) continue;
      entries.push({
        ...shared,
        key: `run:${run.id}`,
        start: run.startedAt,
        run: run.id,
        outcome: run.outcome,
        ...(run.session ? { session: run.session } : {}),
      });
    }
    let times: number[] = [];
    if (patrol.manifest && !patrol.paused && to > now) {
      const next = patrol.nextRunAt;
      times =
        patrolTimes(patrol.manifest.schedule, Math.max(from, now), to) ??
        (next !== undefined && next >= Math.max(from, now) && next < to ? [next] : []);
    }
    const often = crowded(times).size > 0;
    if (often || buried.size > 0) frequent.push({ patrol: patrol.id, title });
    if (often) continue;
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
    return neverFalls(event.when);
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
    // A page left open can ask for a time that has since been changed.
    const day = dayNumber(change.at.slice(0, 10))!;
    const falls = startDays(when, day, day + 1).length > 0;
    if (!falls || change.at.slice(10) !== ('date' in when ? '' : when.start.slice(10)))
      return { refused: 'the event is no longer at that time' };
    const except = [...new Set([...(when.except ?? []), change.at])];
    if (except.length > 366) return { refused: 'too many of its times are skipped; end it and start a new one' };
    const left = { ...event, when: { ...when, except } as CalendarWhen };
    // Its last time gone, the series has nothing left to show.
    if (neverFalls(left.when)) remove.run(node, id);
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
