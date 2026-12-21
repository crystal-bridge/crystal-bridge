import {
  type CalendarChangedFrame,
  type CalendarEntry,
  type CalendarEventInput,
  CalendarPage,
} from '@crystal-bridge/protocol';
import { useCallback, useEffect, useState } from 'react';
import { send, UNREACHABLE } from './api.js';
import type { HubClient } from './hub.js';

/**
 * A Kingdom's Calendar page (docs/CALENDAR.md): which days a view shows, where each entry goes on them, and the hub's
 * calls. Days are this browser's own, named `2026-12-21`, so an all-day event is on the same day wherever it's read.
 */

export const CALENDAR_VIEWS = ['month', 'week', 'day'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

export const DAY_MINUTES = 24 * 60;
/** How tall a moment (an entry without an end) is taken to be, so its neighbours sit beside it. */
const MOMENT_MINUTES = 30;

const two = (value: number) => String(value).padStart(2, '0');

/** The day a time falls on here. */
export function dayOf(time: number | Date): string {
  const date = new Date(time);
  return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The start of a day here. */
export function dateOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year!, month! - 1, date!);
}

export function addDays(day: string, count: number): string {
  const date = dateOf(day);
  date.setDate(date.getDate() + count);
  return dayOf(date);
}

/** Days from one to another. Rounded, as a day with a clock change isn't 24 hours. */
export function daysBetween(from: string, to: string): number {
  return Math.round((dateOf(to).getTime() - dateOf(from).getTime()) / (DAY_MINUTES * 60_000));
}

/** The day a week starts on for a locale, 0 for Sunday. Not every browser says; the fallback is Monday, bar the US. */
export function weekStartOf(language: string): number {
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    if (first !== undefined) return first % 7;
    return locale.maximize().region === 'US' ? 0 : 1;
  } catch {
    return 1;
  }
}

function weekOf(day: string, weekStart: number): string {
  return addDays(day, -((dateOf(day).getDay() - weekStart + 7) % 7));
}

/** The days a view shows around a day: whole weeks for a month, and only as many as it needs. */
export function daysShown(view: CalendarView, day: string, weekStart: number): string[] {
  if (view === 'day') return [day];
  const month = day.slice(0, 7);
  let first = weekOf(view === 'week' ? day : `${month}-01`, weekStart);
  const days: string[] = [];
  do {
    for (let i = 0; i < 7; i++) days.push(addDays(first, i));
    first = addDays(first, 7);
  } while (view === 'month' && first.slice(0, 7) === month);
  return days;
}

/** The day a view moves to, forward (1) or back (-1). A month lands on its first, which every month has. */
export function moveDay(view: CalendarView, day: string, by: 1 | -1): string {
  if (view !== 'month') return addDays(day, by * (view === 'week' ? 7 : 1));
  const date = dateOf(day);
  return dayOf(new Date(date.getFullYear(), date.getMonth() + by, 1));
}

const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(undefined, options).format(date);

export function dayText(day: string, options: Intl.DateTimeFormatOptions): string {
  return format(dateOf(day), options);
}

export const clockText = (time: number) => format(new Date(time), { hour: 'numeric', minute: '2-digit' });

/** The heading over a view: "December 2026", "Dec 21 – 27, 2026", "Monday, December 21, 2026". */
export function viewTitle(view: CalendarView, day: string, days: readonly string[]): string {
  if (view === 'month') return dayText(day, { month: 'long', year: 'numeric' });
  if (view === 'day') return dayText(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).formatRange(
    dateOf(days[0]!),
    dateOf(days.at(-1)!),
  );
}

/** An entry's days when it's drawn as a bar: an all-day one, or one a whole day long or more. */
function barDays(entry: CalendarEntry): { from: string; to: string } | undefined {
  if (entry.date) return { from: entry.date, to: addDays(entry.date, (entry.days ?? 1) - 1) };
  if (entry.start === undefined || entry.end === undefined) return undefined;
  if (entry.end - entry.start < DAY_MINUTES * 60_000) return undefined;
  return { from: dayOf(entry.start), to: dayOf(entry.end - 1) };
}

/** A bar on one day of a week's row; the same `lane` on each day, so it reads as one. */
export interface Bar {
  entry: CalendarEntry;
  first: boolean;
  last: boolean;
}

/** Each day's bars for one row of days, by lane; a lane another day uses is `undefined`, to keep its room. */
export function barsFor(entries: readonly CalendarEntry[], days: readonly string[]): (Bar | undefined)[][] {
  const rows: (Bar | undefined)[][] = days.map(() => []);
  const bars = entries
    .flatMap((entry) => {
      const span = barDays(entry);
      return span && span.from <= days.at(-1)! && span.to >= days[0]! ? [{ entry, ...span }] : [];
    })
    .sort((a, b) => a.from.localeCompare(b.from) || b.to.localeCompare(a.to));
  for (const { entry, from, to } of bars) {
    const on = days.flatMap((day, index) => (day >= from && day <= to ? [index] : []));
    let lane = 0;
    while (on.some((index) => rows[index]![lane])) lane++;
    for (const index of on) {
      const row = rows[index]!;
      while (row.length < lane) row.push(undefined);
      row[lane] = { entry, first: days[index] === from, last: days[index] === to };
    }
  }
  return rows;
}

/** An entry's part of one day's hours. */
export interface Block {
  entry: CalendarEntry;
  /** Minutes since midnight on the clock, which an entry across a clock change is drawn by. */
  from: number;
  to: number;
  /** It started on an earlier day. */
  continued: boolean;
  /** Where it goes across the day's column, and how wide it is, as fractions of it. */
  left: number;
  width: number;
}

/** The events' share of the column where something else, such as a Patrol's run, is on at the same time. */
const EVENTS_SHARE = 0.72;

const clockMinutes = (time: number) => {
  const date = new Date(time);
  return date.getHours() * 60 + date.getMinutes();
};

/**
 * The timed entries on one day, those that overlap side by side. One past midnight is on both days. Your events share
 * most of the width and the rest goes beside them, so a Patrol setting out doesn't squeeze what you're there to read.
 */
export function blocksOn(entries: readonly CalendarEntry[], day: string): Block[] {
  const blocks: Block[] = entries.flatMap((entry) => {
    if (entry.start === undefined || barDays(entry)) return [];
    const startDay = dayOf(entry.start);
    // An end at midnight belongs to the day before it.
    const endDay = entry.end === undefined || entry.end <= entry.start ? startDay : dayOf(entry.end - 1);
    if (day < startDay || day > endDay) return [];
    const from = day === startDay ? clockMinutes(entry.start) : 0;
    const end = entry.end === undefined ? from + MOMENT_MINUTES : clockMinutes(entry.end - 60_000) + 1;
    const to = day === endDay ? Math.max(from + 1, Math.min(end, DAY_MINUTES)) : DAY_MINUTES;
    return [{ entry, from, to, continued: day !== startDay, left: 0, width: 1 }];
  });
  blocks.sort((a, b) => a.from - b.from || b.to - a.to);
  /** Shares `width` of the column from `left` out among some of a group. */
  const share = (group: Block[], left: number, width: number) => {
    const column = new Map<Block, number>();
    for (const block of group) {
      const taken = new Set([...column].filter(([one]) => heightEnd(one) > block.from).map(([, taken]) => taken));
      let free = 0;
      while (taken.has(free)) free++;
      column.set(block, free);
    }
    const columns = Math.max(0, ...column.values()) + 1;
    for (const [block, at] of column) {
      block.left = left + (at / columns) * width;
      block.width = width / columns;
    }
  };
  let group: Block[] = [];
  let ends = 0;
  const close = () => {
    const events = group.filter((block) => block.entry.source === 'events');
    const others = group.filter((block) => block.entry.source !== 'events');
    const split = events.length > 0 && others.length > 0 ? EVENTS_SHARE : events.length > 0 ? 1 : 0;
    share(events, 0, split);
    share(others, split, 1 - split);
    group = [];
  };
  for (const block of blocks) {
    // A short one is drawn as tall as a moment, so it takes up that much.
    if (block.from >= ends) close();
    ends = group.length === 0 ? heightEnd(block) : Math.max(ends, heightEnd(block));
    group.push(block);
  }
  close();
  return blocks;
}

/** Where a block's drawing ends: a short one is as tall as a moment, to have room for its title. */
export const heightEnd = (block: Pick<Block, 'from' | 'to'>) => Math.max(block.to, block.from + MOMENT_MINUTES);

export interface CalendarState {
  page: CalendarPage;
  loaded: boolean;
  error?: string | undefined;
}

const EMPTY: CalendarPage = { entries: [], events: [], frequent: [] };
const calendarPath = (node: string) => `/api/nodes/${encodeURIComponent(node)}/calendar`;
/** Frames come in bursts (a Patrol's list, then its run), and one read covers them. */
const SETTLE_MS = 150;

/**
 * A Kingdom's Calendar over some days, read again when its events or Patrols change and when the socket comes back.
 * Moving to other days keeps the entries shown until the new ones land.
 */
export function useCalendar(
  hub: HubClient,
  node: string,
  days: readonly string[],
): CalendarState & { reload: () => void } {
  const [state, setState] = useState<CalendarState>({ page: EMPTY, loaded: false });
  const [round, setRound] = useState(0);
  const from = dateOf(days[0]!).getTime();
  const to = dateOf(addDays(days.at(-1)!, 1)).getTime();
  const reload = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    const abort = new AbortController();
    void send(`${calendarPath(node)}?from=${from}&to=${to}`, 'GET', undefined, abort.signal)
      .then(async (response) => CalendarPage.parse(await response.json()))
      .then((page) => {
        if (!abort.signal.aborted) setState({ page, loaded: true });
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        setState((known) => ({ ...known, error: error instanceof Error ? error.message : UNREACHABLE }));
      });
    return () => abort.abort();
  }, [node, from, to, round]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = (frame: { node: string } | CalendarChangedFrame) => {
      if (frame.node !== node) return;
      clearTimeout(timer);
      timer = setTimeout(reload, SETTLE_MS);
    };
    const stops = [hub.onCalendarChanged(soon), hub.onPatrols(soon), hub.onReconnect(reload)];
    return () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [hub, node, reload]);
  return { ...state, reload };
}

/** Which of an event's times a change is for: one, by the entry's `at`, or all of them. */
export interface EventTarget {
  id: string;
  at?: string | undefined;
}

/** Adds an event, or saves over the target: one time of it, or the whole of it. */
export async function saveEvent(
  node: string,
  target: EventTarget | undefined,
  event: CalendarEventInput,
): Promise<void> {
  const events = `${calendarPath(node)}/events`;
  if (!target) await send(events, 'POST', event);
  else if (target.at) await send(`${events}/${target.id}/once`, 'POST', { at: target.at, event });
  else await send(`${events}/${target.id}`, 'PUT', event);
}

export async function deleteEvent(node: string, target: EventTarget): Promise<void> {
  const event = `${calendarPath(node)}/events/${target.id}`;
  if (target.at) await send(`${event}/once`, 'POST', { at: target.at });
  else await send(event, 'DELETE');
}
