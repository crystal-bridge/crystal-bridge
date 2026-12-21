import { describe, expect, it } from 'vitest';
import { CalendarEventInput, CalendarOnceChange, CalendarWhen } from './calendar.js';

const timed = { start: '2026-12-21T19:00', timezone: 'America/Chicago', minutes: 120 };

describe('CalendarWhen', () => {
  it('takes a time in a zone or whole days, once or repeating', () => {
    for (const when of [
      timed,
      { ...timed, rule: 'FREQ=WEEKLY;INTERVAL=4;BYDAY=MO', except: ['2027-01-18T19:00'] },
      { date: '2026-12-25', days: 2 },
      { date: '2026-12-25', days: 1, rule: 'FREQ=YEARLY' },
    ])
      expect(CalendarWhen.parse(when)).toEqual(when);
    expect(CalendarWhen.parse({ date: '2026-12-25' })).toEqual({ date: '2026-12-25', days: 1 });
  });

  it('refuses a rule that isn’t RRULE parts, a zone or date that doesn’t exist, and both kinds at once', () => {
    for (const when of [
      { ...timed, rule: 'FREQ=DAILY\nDTSTART:20260101' },
      { ...timed, timezone: 'Mars/Olympus' },
      { ...timed, start: '2026-12-21T25:00' },
      { date: '2026-02-30' },
      { ...timed, start: '2026-02-30T09:00' },
      { ...timed, except: ['2026-13-01T09:00'] },
      { date: '1899-12-31' },
      { ...timed, start: '0001-01-01T09:00' },
      { ...timed, date: '2026-12-25' },
      { ...timed, minutes: 0 },
    ])
      expect(CalendarWhen.safeParse(when).success).toBe(false);
  });
});

describe('CalendarEventInput', () => {
  it('needs a one-line title, and fills in empty notes', () => {
    expect(CalendarEventInput.parse({ title: ' Focus ', when: timed })).toMatchObject({ title: 'Focus', notes: '' });
    expect(CalendarEventInput.safeParse({ title: 'a\nb', when: timed }).success).toBe(false);
  });
});

describe('CalendarOnceChange', () => {
  it('takes a day or a time that exists', () => {
    for (const at of ['2028-02-29', '2028-02-29T09:00'])
      expect(CalendarOnceChange.safeParse({ at }).success).toBe(true);
    for (const at of ['2027-02-29', '2027-02-29T09:00', '2027-13-01T09:00'])
      expect([at, CalendarOnceChange.safeParse({ at }).success]).toEqual([at, false]);
  });
});
