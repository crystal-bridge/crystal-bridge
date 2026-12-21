import type { CalendarWhen } from '@crystal-bridge/protocol';
import { zoneKnown } from './recurrence.js';
/**
 * The days a repeat falls on, for the hub's Calendar (docs/CALENDAR.md): the everyday part of RFC 5545, daily at the
 * finest. The library behind `recurrenceOf` takes every rule there is, some slow enough to stall a hub for seconds, and
 * the hub works these out on the thread that serves everything. Here the work is one cheap look at each day between the
 * start and the page at the very most, whatever the rule. Days are counted from 1970, so nothing here has a zone.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** The most times a repeat can count to. */
export const MAX_REPEAT_COUNT = 1000;
/** How far past its start a repeat's first day may be, in days looked at: about 40 years. */
const FIRST_LOOK = 15_000;

type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

/** How each RRULE part a repeat may use reads, and the longest list it takes. */
const PARTS: Record<string, { value: RegExp; most: number }> = {
  FREQ: { value: /^(DAILY|WEEKLY|MONTHLY|YEARLY)$/, most: 1 },
  INTERVAL: { value: /^[1-9]\d{0,2}$/, most: 1 },
  COUNT: { value: /^[1-9]\d{0,3}$/, most: 1 },
  UNTIL: { value: /^\d{8}$/, most: 1 },
  WKST: { value: /^(MO|TU|WE|TH|FR|SA|SU)$/, most: 1 },
  BYDAY: { value: /^([+-]?([1-9]|[1-4]\d|5[0-3]))?(MO|TU|WE|TH|FR|SA|SU)$/, most: 7 },
  BYMONTHDAY: { value: /^-?([1-9]|[12]\d|3[01])$/, most: 31 },
  BYMONTH: { value: /^([1-9]|1[0-2])$/, most: 12 },
  BYSETPOS: { value: /^-?([1-9]|[1-9]\d|[12]\d\d|3[0-5]\d|36[0-6])$/, most: 7 },
};

export interface Repeat {
  freq: Freq;
  interval: number;
  count?: number;
  /** The last day it may fall on. */
  until?: number;
  weekStart: number;
  /** Days of the week, each with which one in its month or year, or 0 for every one. */
  weekdays?: { day: number; nth: number }[];
  monthDays?: number[];
  months?: number[];
  positions?: number[];
}

/** A repeat's parts, or what it has that isn't taken. Each comes once: a second would override the first. */
export function repeatOf(rule: string): Repeat | string {
  const parts = new Map<string, string[]>();
  for (const part of rule.split(';')) {
    const [key = '', value = '', ...rest] = part.split('=');
    const known = Object.hasOwn(PARTS, key) ? PARTS[key] : undefined;
    if (!known) return `a repeat takes RRULE parts such as FREQ=WEEKLY;BYDAY=TU, from ${Object.keys(PARTS).join(', ')}`;
    if (parts.has(key)) return `a repeat gives ${key} once`;
    const list = value.split(',');
    if (rest.length > 0 || list.length > known.most || !list.every((one) => known.value.test(one)))
      return key === 'FREQ'
        ? 'an event repeats daily, weekly, monthly or yearly, at its own time of day'
        : `a repeat can't have ${part}`;
    parts.set(key, list);
  }
  const freq = parts.get('FREQ')?.[0] as Freq | undefined;
  if (!freq) return 'a repeat needs FREQ, such as FREQ=WEEKLY';
  const numbers = (key: string) => parts.get(key)?.map(Number);
  const count = numbers('COUNT')?.[0];
  if (count !== undefined && count > MAX_REPEAT_COUNT)
    return `a repeat counts to ${MAX_REPEAT_COUNT} at most; give it an UNTIL date, or no end`;
  const untilText = parts.get('UNTIL')?.[0];
  if (count !== undefined && untilText) return 'COUNT and UNTIL both end a repeat; give one';
  const until = untilText && dayNumber(`${untilText.slice(0, 4)}-${untilText.slice(4, 6)}-${untilText.slice(6)}`);
  if (untilText && until === undefined) return `UNTIL=${untilText} is no day`;
  const weekdays = parts.get('BYDAY')?.map((one) => ({
    day: WEEKDAYS.indexOf(one.slice(-2)),
    nth: Number(one.slice(0, -2) || 0),
  }));
  const often = freq === 'DAILY' || freq === 'WEEKLY';
  // As RFC 5545 has it: these mean nothing in a period this short.
  if (often && weekdays?.some((one) => one.nth !== 0)) return `a ${freq} repeat takes plain weekdays, such as BYDAY=TU`;
  if (freq === 'WEEKLY' && parts.has('BYMONTHDAY')) return "a WEEKLY repeat can't have BYMONTHDAY";
  if (parts.has('BYSETPOS') && (often || !(weekdays ?? parts.get('BYMONTHDAY'))))
    return 'BYSETPOS picks from the BYDAY or BYMONTHDAY days of a MONTHLY or YEARLY repeat';
  const [monthDays, months, positions] = [numbers('BYMONTHDAY'), numbers('BYMONTH'), numbers('BYSETPOS')];
  return {
    freq,
    interval: numbers('INTERVAL')?.[0] ?? 1,
    weekStart: WEEKDAYS.indexOf(parts.get('WKST')?.[0] ?? 'MO'),
    ...(count === undefined ? {} : { count }),
    ...(typeof until === 'number' ? { until } : {}),
    ...(weekdays ? { weekdays } : {}),
    ...(monthDays ? { monthDays } : {}),
    ...(months ? { months } : {}),
    ...(positions ? { positions } : {}),
  };
}

/** A day such as `2026-12-21` as a count from 1970, or nothing for one that doesn't exist. */
export function dayNumber(text: string): number | undefined {
  const time = Date.parse(`${text}T00:00Z`);
  // Some engines roll the 30th of February over instead of refusing it.
  return Number.isNaN(time) || dayText(time / DAY_MS) !== text ? undefined : time / DAY_MS;
}

export const dayText = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);

const firstOf = (year: number, month: number): number => Date.UTC(year, month - 1, 1) / DAY_MS;
const weekdayOf = (day: number): number => (((day + 4) % 7) + 7) % 7;

/** One stretch of days within a month, so each day's date is a sum and not a conversion. */
interface Stretch {
  from: number;
  to: number;
  month: number;
  monthFirst: number;
  monthLast: number;
  yearFirst: number;
  yearLast: number;
}

/** The parts of each month a stretch of days covers. */
function stretches(from: number, to: number): Stretch[] {
  const list: Stretch[] = [];
  for (let at = from; at <= to;) {
    const date = new Date(at * DAY_MS);
    const [year, month] = [date.getUTCFullYear(), date.getUTCMonth() + 1];
    const monthLast = firstOf(year, month + 1) - 1;
    list.push({
      from: at,
      to: Math.min(to, monthLast),
      month,
      monthFirst: firstOf(year, month),
      monthLast,
      yearFirst: firstOf(year, 1),
      yearLast: firstOf(year + 1, 1) - 1,
    });
    at = monthLast + 1;
  }
  return list;
}

/**
 * The days a repeat falls on from `from` until `to`, in order, at most `max`. It starts at `start` or the first day after
 * it that fits. A `count` counts from there; without one, periods before `from` aren't looked at.
 */
export function repeatDays(repeat: Repeat, start: number, from: number, to: number, max = Infinity): number[] {
  const { freq, interval, count, weekdays, monthDays, months, positions } = repeat;
  const days: number[] = [];
  const end = Math.min(to - 1, repeat.until ?? Infinity);
  // Bounds that aren't numbers end here too: no day is past them, so the walk would never end.
  if (!(from <= end)) return days;
  const startDate = new Date(start * DAY_MS);
  const [startYear, startMonth, startDay] = [
    startDate.getUTCFullYear(),
    startDate.getUTCMonth() + 1,
    startDate.getUTCDate(),
  ];
  const weekFirst = start - ((weekdayOf(start) - repeat.weekStart + 7) % 7);
  /** A period's first and last day. */
  const period = (index: number): [number, number] => {
    const step = index * interval;
    if (freq === 'WEEKLY') return [weekFirst + step * 7, weekFirst + step * 7 + 6];
    if (freq === 'MONTHLY')
      return [firstOf(startYear, startMonth + step), firstOf(startYear, startMonth + step + 1) - 1];
    return [firstOf(startYear + step, 1), firstOf(startYear + step + 1, 1) - 1];
  };
  const fits = (day: number, at: Stretch): boolean => {
    if (months && !months.includes(at.month)) return false;
    const date = day - at.monthFirst + 1;
    if (monthDays && !monthDays.includes(date) && !monthDays.includes(day - at.monthLast - 1)) return false;
    if (weekdays) {
      const [first, last] = freq === 'MONTHLY' || months ? [at.monthFirst, at.monthLast] : [at.yearFirst, at.yearLast];
      const weekday = weekdayOf(day);
      return weekdays.some(
        ({ day: one, nth }) =>
          one === weekday &&
          (nth === 0 || nth === (nth > 0 ? Math.floor((day - first) / 7) + 1 : -Math.floor((last - day) / 7) - 1)),
      );
    }
    if (monthDays || freq === 'DAILY') return true;
    if (freq === 'WEEKLY') return weekdayOf(day) === weekdayOf(start);
    return date === startDay && (freq === 'MONTHLY' || Boolean(months) || at.month === startMonth);
  };

  let counted = 0;
  /** Takes the next day the repeat falls on, and says whether that's the last one wanted. */
  const last = (day: number): boolean => {
    if (day > end || counted++ === count) return true;
    if (day >= from) days.push(day);
    return days.length >= max;
  };

  // A day at a time, the most steps a repeat takes, so it keeps the month it's in and leaps those the rule leaves out.
  if (freq === 'DAILY') {
    let month: Stretch | undefined;
    let day = count === undefined && from > start ? start + Math.ceil((from - start) / interval) * interval : start;
    while (day <= end) {
      if (!month || day > month.monthLast) month = stretches(day, day)[0]!;
      const leap = months && !months.includes(month.month) ? month.monthLast + 1 - day : 1;
      if (leap === 1 && fits(day, month) && last(day)) break;
      day += Math.ceil(leap / interval) * interval;
    }
    return days;
  }

  let index = 0;
  if (count === undefined && from > start) {
    // The longest a period can be, so this never lands past the one `from` is in.
    const longest = { WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[freq] * interval;
    index = Math.max(0, Math.floor((from - start) / longest) - 1);
  }
  for (; ; index++) {
    const [first, final] = period(index);
    if (first > end) return days;
    if (final < start || (count === undefined && final < from)) continue;
    let found: number[] = [];
    for (const at of stretches(first, final)) {
      if (months && !months.includes(at.month)) continue;
      for (let day = at.from; day <= at.to; day++) if (fits(day, at)) found.push(day);
    }
    if (positions) {
      const picked = positions.map((one) => found.at(one > 0 ? one - 1 : one));
      found = [...new Set(picked.filter((day) => day !== undefined))].sort((a, b) => a - b);
    }
    for (const day of found) {
      if (day >= start && last(day)) return days;
    }
  }
}

/** The first day a repeat falls on that `skipped` doesn't have, or nothing if it never does. */
export function firstDay(repeat: Repeat, start: number, skipped: ReadonlySet<number>): number | undefined {
  // On from the last one skipped, so that taking out many times doesn't use up the days looked at.
  const last = Math.max(start, ...skipped);
  const looked = last + FIRST_LOOK * Math.max(1, repeat.freq === 'DAILY' ? 1 : Math.min(repeat.interval, 20));
  return repeatDays(repeat, start, start, looked, skipped.size + 1).find((day) => !skipped.has(day));
}

/** An event's repeat with the day it starts, or why it can't be followed. */
function seriesOf(when: CalendarWhen): { repeat: Repeat; start: number } | string {
  const text = 'date' in when ? when.date : when.start;
  const start = dayNumber(text.slice(0, 10));
  if (start === undefined) return `${text} is no day`;
  if ('timezone' in when && !zoneKnown(when.timezone))
    return `${when.timezone} is no time zone the Calendar knows; use a full name such as America/Chicago`;
  const repeat = repeatOf(when.rule ?? 'FREQ=DAILY;COUNT=1');
  return typeof repeat === 'string' ? repeat : { repeat, start };
}

/** A day of an event as its `except` has it: every time of an event is at its one time of day. */
const textIn = (when: CalendarWhen, day: number) => dayText(day) + ('date' in when ? '' : when.start.slice(10));

/** The days an event starts on from `from` until `to`. */
export function eventDays(when: CalendarWhen, from: number, to: number): number[] {
  const series = seriesOf(when);
  if (typeof series === 'string') return [];
  const days = repeatDays(series.repeat, series.start, from, to);
  if (days.length === 0 || !when.except) return days;
  const skipped = new Set<string>(when.except);
  return days.filter((day) => !skipped.has(textIn(when, day)));
}

/** The first day an event is on, or why it never is. */
export function firstEventDay(when: CalendarWhen): number | string {
  const series = seriesOf(when);
  if (typeof series === 'string') return series;
  const skipped = new Set<number>();
  for (const one of when.except ?? []) {
    const day = dayNumber(one.slice(0, 10));
    if (day !== undefined && textIn(when, day) === one) skipped.add(day);
  }
  return firstDay(series.repeat, series.start, skipped) ?? 'that repeat never comes round, or not for decades';
}
