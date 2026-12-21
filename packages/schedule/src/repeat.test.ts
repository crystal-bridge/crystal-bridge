import { describe, expect, it } from 'vitest';
import { recurrenceOf } from './recurrence.js';
import { dayNumber, dayText, firstDay, firstEventDay, repeatDays, repeatOf, type Repeat } from './repeat.js';

const day = (text: string) => dayNumber(text)!;
const parsed = (rule: string): Repeat => {
  const repeat = repeatOf(rule);
  if (typeof repeat === 'string') throw new Error(`${rule}: ${repeat}`);
  return repeat;
};
const days = (rule: string, start: string, from: string, to: string) =>
  repeatDays(parsed(rule), day(start), day(from), day(to)).map(dayText);
/** What the full library gives for the same rule. */
function library(rule: string, start: string, from: string, to: string): string[] {
  const recurrence = recurrenceOf({ rule, start: `${start}T00:00`, timezone: 'UTC' });
  if (typeof recurrence === 'string') return [];
  const list: string[] = [];
  for (let at = day(from) * 864e5 - 1; ;) {
    const next = recurrence.next(at);
    if (next === undefined || next >= day(to) * 864e5) return list;
    list.push(new Date(next).toISOString().slice(0, 10));
    at = next;
  }
}

describe('repeatDays', () => {
  it('gives the days of everyday rules', () => {
    expect(days('FREQ=WEEKLY;INTERVAL=4', '2027-01-04', '2027-02-01', '2027-04-01')).toEqual([
      '2027-02-01',
      '2027-03-01',
      '2027-03-29',
    ]);
    expect(days('FREQ=MONTHLY;BYDAY=2TU', '2027-01-01', '2027-01-01', '2027-04-01')).toEqual([
      '2027-01-12',
      '2027-02-09',
      '2027-03-09',
    ]);
    expect(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2027-01-01', '2027-01-01', '2027-04-01')).toEqual([
      '2027-01-29',
      '2027-02-26',
      '2027-03-31',
    ]);
    expect(days('FREQ=MONTHLY', '2027-01-31', '2027-01-01', '2027-06-01')).toEqual([
      '2027-01-31',
      '2027-03-31',
      '2027-05-31',
    ]);
    expect(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '2026-01-01', '2026-01-01', '2028-01-01')).toEqual([
      '2026-11-26',
      '2027-11-25',
    ]);
    expect(days('FREQ=DAILY;UNTIL=20270103', '2027-01-01', '2026-01-01', '2028-01-01')).toHaveLength(3);
  });

  it('counts from the start, however late the page', () => {
    expect(days('FREQ=WEEKLY;COUNT=3', '2027-01-04', '2027-01-18', '2028-01-01')).toEqual(['2027-01-18']);
    expect(days('FREQ=WEEKLY;COUNT=3', '2027-01-04', '2027-01-19', '2028-01-01')).toEqual([]);
  });

  it('agrees with the full library on rules made up at random', () => {
    // A fixed sequence, so a failure comes back.
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const some = <T>(from: readonly T[], most: number) =>
      [...new Set(Array.from({ length: 1 + random(most) }, () => from[random(from.length)]!))].join();
    const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
    let compared = 0;
    for (let i = 0; i < 400; i++) {
      const freq = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'][random(4)]!;
      const parts = [`FREQ=${freq}`];
      if (random(2)) parts.push(`INTERVAL=${1 + random(5)}`);
      if (random(3) === 0) parts.push(`BYMONTH=${some([1, 2, 3, 5, 8, 11, 12], 3)}`);
      const nth = freq === 'MONTHLY' || (freq === 'YEARLY' && parts.some((part) => part.startsWith('BYMONTH')));
      const byDay = random(2) === 0;
      if (byDay) parts.push(`BYDAY=${some(nth && random(2) ? ['1MO', '2TU', '-1FR', '3SU'] : weekdays, 3)}`);
      else if (freq !== 'WEEKLY' && random(2)) parts.push(`BYMONTHDAY=${some([1, 13, 15, 29, 31, -1, -2], 3)}`);
      if (freq === 'MONTHLY' && byDay && random(3) === 0) parts.push(`BYSETPOS=${some([1, 2, -1], 2)}`);
      if (random(4) === 0) parts.push(`COUNT=${1 + random(20)}`);
      if (freq === 'WEEKLY' && random(2)) parts.push(`WKST=${weekdays[random(7)]}`);
      const rule = parts.join(';');
      const start = dayText(day('2024-01-01') + random(1000));
      const from = dayText(day(start) + random(500));
      const to = dayText(day(from) + 120);
      expect([rule, start, from, days(rule, start, from, to)]).toEqual([
        rule,
        start,
        from,
        library(rule, start, from, to),
      ]);
      compared += days(rule, start, from, to).length;
    }
    expect(compared).toBeGreaterThan(500);
  }, 60_000);

  it('gives nothing for a stretch with no days, or bounds that aren’t numbers', () => {
    const weekly = parsed('FREQ=WEEKLY');
    expect(repeatDays(weekly, 0, 10, 10)).toEqual([]);
    expect(repeatDays(weekly, 0, NaN, NaN)).toEqual([]);
    expect(repeatDays(parsed('FREQ=DAILY'), 0, 0, NaN)).toEqual([]);
  });

  it('stays quick for every rule it takes, from any start', () => {
    const list = (count: number) => Array.from({ length: count }, (_, index) => index + 1).join();
    const all = 'BYDAY=MO,TU,WE,TH,FR,SA,SU';
    const began = performance.now();
    const rules = [
      'FREQ=DAILY;COUNT=1000;BYMONTH=1,2,3,4,5,6,9,10,11,12',
      `FREQ=DAILY;COUNT=1000;BYMONTH=2;BYMONTHDAY=29;${all}`,
      'FREQ=DAILY;COUNT=1000;BYMONTH=2;BYMONTHDAY=30',
      `FREQ=YEARLY;COUNT=1000;BYMONTH=${list(12)};BYMONTHDAY=${list(31)};${all};BYSETPOS=366`,
      `FREQ=YEARLY;COUNT=1000;BYDAY=53MO,53TU,53WE,53TH,53FR,53SA,53SU`,
      `FREQ=MONTHLY;COUNT=1000;${all};BYSETPOS=99`,
      `FREQ=WEEKLY;COUNT=1000;${all};BYMONTH=2`,
    ];
    for (const rule of rules)
      for (const start of ['1900-01-01', '2024-08-01']) days(rule, start, '2222-01-01', '2222-03-01');
    // Measured at about 30 ms for the lot; the library took up to 21 seconds for one.
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe('firstDay', () => {
  it('finds a rare first day, and none for one that never comes or is all skipped', () => {
    const first = (rule: string, skipped: string[] = []) =>
      firstDay(parsed(rule), day('2027-01-01'), new Set(skipped.map(day)));
    expect(dayText(first('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29')!)).toBe('2028-02-29');
    expect(first('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30')).toBeUndefined();
    expect(first('FREQ=DAILY;UNTIL=20260101')).toBeUndefined();
    expect(first('FREQ=DAILY;COUNT=2', ['2027-01-01', '2027-01-02'])).toBeUndefined();
    expect(dayText(first('FREQ=DAILY;COUNT=3', ['2027-01-01', '2027-01-02'])!)).toBe('2027-01-03');
  });
});

describe('firstEventDay', () => {
  const yearly = { date: '1980-02-29', days: 1, rule: 'FREQ=YEARLY' };

  it('looks on from the last day skipped, however long after the start', () => {
    const except = Array.from({ length: 11 }, (_, index) => `${1980 + index * 4}-02-29`);
    expect(firstEventDay({ ...yearly, except })).toBe(day('2024-02-29'));
    expect(firstEventDay({ ...yearly, rule: 'FREQ=YEARLY;COUNT=11', except })).toMatch(/never comes round/);
  });

  it('refuses a zone it can’t place a time in, which Intl alone would take', () => {
    const at = { start: '2027-01-04T09:00', minutes: 30 };
    for (const timezone of ['PST', 'IST', 'BST', 'Mars/Olympus'])
      expect(firstEventDay({ ...at, timezone })).toMatch(/no time zone/);
    for (const timezone of ['America/Los_Angeles', 'UTC', 'EST', '+05:30'])
      expect(firstEventDay({ ...at, timezone })).toBe(day('2027-01-04'));
  });
});

describe('repeatOf', () => {
  it('refuses what it can’t follow, a part given twice and combinations RFC 5545 has no meaning for', () => {
    for (const rule of [
      'RSCALE=CHINESE;FREQ=YEARLY;SKIP=FORWARD',
      'FREQ=YEARLY;BYWEEKNO=1,2,3',
      'FREQ=YEARLY;BYYEARDAY=1',
      'FREQ=HOURLY',
      'FREQ=DAILY;BYHOUR=1,2',
      'FREQ=DAILY;FREQ=MINUTELY',
      'FREQ=DAILY;COUNT=1001',
      'FREQ=DAILY;COUNT=2;UNTIL=20270101',
      'FREQ=DAILY;UNTIL=20270230',
      'FREQ=DAILY;BYDAY=1MO',
      'FREQ=WEEKLY;BYMONTHDAY=1',
      'FREQ=WEEKLY;BYDAY=MO;BYSETPOS=1',
      'FREQ=MONTHLY;BYSETPOS=1',
      `FREQ=MONTHLY;BYDAY=${Array(8).fill('MO').join()}`,
      'FREQ=DAILY;constructor=1',
      'INTERVAL=2',
      'FREQ=DAILY;',
      'FREQ=DAILY=1',
    ])
      expect([rule, typeof repeatOf(rule)]).toEqual([rule, 'string']);
  });
});
