import type { CalendarEntry } from '@crystal-bridge/protocol';
import { describe, expect, it } from 'vitest';
import { barsFor, blocksOn, dayOf, daysBetween, daysShown, moveDay, weekStartOf } from './calendar.js';

const at = (day: string, clock: string) => new Date(`${day}T${clock}`).getTime();
const timed = (key: string, day: string, from: string, to?: string, endDay = day): CalendarEntry => ({
  key,
  source: 'events',
  title: key,
  start: at(day, from),
  ...(to ? { end: at(endDay, to) } : {}),
});
const allDay = (key: string, date: string, days = 1): CalendarEntry => ({
  key,
  source: 'events',
  title: key,
  date,
  days,
});

describe('the days a view shows', () => {
  it('fills whole weeks around a month, from the locale’s first day', () => {
    const monday = daysShown('month', '2026-12-21', 1);
    expect([monday[0], monday.at(-1), monday.length]).toEqual(['2026-11-30', '2027-01-03', 35]);
    const sunday = daysShown('month', '2026-12-21', 0);
    expect([sunday[0], sunday.at(-1)]).toEqual(['2026-11-29', '2027-01-02']);
    // August 2026 starts on a Saturday, so a Monday week needs six rows.
    expect(daysShown('month', '2026-08-10', 1)).toHaveLength(42);
    expect(daysShown('week', '2026-12-27', 1)[0]).toBe('2026-12-21');
  });

  it('moves by the view, and a month never skips a short one', () => {
    expect(moveDay('month', '2027-01-31', 1)).toBe('2027-02-01');
    expect(moveDay('month', '2027-01-31', -1)).toBe('2026-12-01');
    expect(moveDay('week', '2026-12-28', 1)).toBe('2027-01-04');
    expect(moveDay('day', '2027-01-01', -1)).toBe('2026-12-31');
  });

  it('starts a US week on Sunday and a German one on Monday', () => {
    expect(weekStartOf('en-US')).toBe(0);
    expect(weekStartOf('de-DE')).toBe(1);
    expect(weekStartOf('not a language')).toBe(1);
  });

  it('counts days across a year, whatever the clocks do', () => {
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
  });
});

describe('bars', () => {
  const week = daysShown('week', '2026-12-21', 1);

  it('keeps a bar in one lane on each of its days, and marks its ends', () => {
    const rows = barsFor([allDay('short', '2026-12-23'), allDay('long', '2026-12-22', 3)], week);
    expect(rows[1]!.map((bar) => bar?.entry.key)).toEqual(['long']);
    expect(rows[2]!.map((bar) => bar?.entry.key)).toEqual(['long', 'short']);
    expect(rows[1]![0]).toMatchObject({ first: true, last: false });
    expect(rows[3]![0]).toMatchObject({ first: false, last: true });
  });

  it('keeps an empty lane’s room, so a bar doesn’t step', () => {
    const rows = barsFor([allDay('a', '2026-12-21', 2), allDay('b', '2026-12-22', 2)], week);
    expect(rows[2]!.map((bar) => bar?.entry.key)).toEqual([undefined, 'b']);
  });

  it('goes on from an earlier week, and draws a day-long timed event as a bar', () => {
    const rows = barsFor(
      [allDay('trip', '2026-12-18', 5), timed('move', '2026-12-24', '09:00', '10:00', '2026-12-25')],
      week,
    );
    expect(rows[0]![0]).toMatchObject({ first: false });
    expect([rows[3]![0]?.entry.key, rows[4]![0]?.entry.key]).toEqual(['move', 'move']);
  });
});

describe('blocks', () => {
  const day = '2026-12-21';

  it('puts what overlaps side by side and gives what doesn’t the full width', () => {
    const blocks = blocksOn(
      [
        timed('a', day, '09:00', '11:00'),
        timed('b', day, '10:00', '12:00'),
        timed('c', day, '11:00', '12:00'),
        timed('d', day, '13:00', '14:00'),
      ],
      day,
    );
    expect(blocks.map(({ entry, left, width }) => [entry.key, left, width])).toEqual([
      ['a', 0, 0.5],
      ['b', 0.5, 0.5],
      ['c', 0, 0.5],
      ['d', 0, 1],
    ]);
  });

  it('makes room for moments and short ones that would be drawn over each other', () => {
    const blocks = blocksOn(
      [timed('run', day, '09:00'), timed('call', day, '09:10', '09:15'), timed('later', day, '09:45')],
      day,
    );
    expect(blocks.map(({ entry, left, width }) => [entry.key, left, width])).toEqual([
      ['run', 0, 0.5],
      ['call', 0.5, 0.5],
      ['later', 0, 1],
    ]);
  });

  it('keeps most of the width for your events when Patrols set out during them', () => {
    const runs = ['09:10', '09:15'].map((clock) => ({ ...timed(clock, day, clock), source: 'patrols' }));
    const blocks = blocksOn([timed('focus', day, '09:00', '11:00'), ...runs], day);
    expect(blocks[0]).toMatchObject({ left: 0, width: 0.72 });
    expect(blocks[1]!.left).toBeCloseTo(0.72);
    expect(blocks[2]!.left).toBeCloseTo(0.86);
    expect(blocksOn(runs, day)[0]).toMatchObject({ left: 0, width: 0.5 });
  });

  it('splits one that goes past midnight, and one that ends at midnight stays on its day', () => {
    const late = timed('late', day, '22:00', '02:00', '2026-12-22');
    expect(blocksOn([late], day)[0]).toMatchObject({ from: 1320, to: 1440 });
    expect(blocksOn([late], '2026-12-22')[0]).toMatchObject({ from: 0, to: 120, continued: true });
    const ends = timed('ends', day, '22:00', '00:00', '2026-12-22');
    expect(blocksOn([ends], day)[0]).toMatchObject({ from: 1320, to: 1440 });
    expect(blocksOn([ends], '2026-12-22')).toEqual([]);
    expect(dayOf(ends.end!)).toBe('2026-12-22');
  });
});
