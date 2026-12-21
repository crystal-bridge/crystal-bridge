import { describe, expect, it } from 'vitest';
import { CalendarEventInput, CalendarWhen, repeatProblem } from './calendar.js';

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

  it('refuses a rule finer than daily, a zone or date that doesn’t exist, and both kinds at once', () => {
    for (const when of [
      { ...timed, rule: 'FREQ=HOURLY' },
      { ...timed, rule: 'FREQ=DAILY;BYHOUR=1,2,3' },
      { ...timed, rule: 'FREQ=DAILY\nDTSTART:20260101' },
      { ...timed, timezone: 'Mars/Olympus' },
      { ...timed, start: '2026-12-21T25:00' },
      { date: '2026-02-30' },
      { ...timed, date: '2026-12-25' },
      { ...timed, minutes: 0 },
    ])
      expect(CalendarWhen.safeParse(when).success).toBe(false);
  });
});

describe('repeatProblem', () => {
  it('takes the everyday rules', () => {
    for (const rule of [
      'FREQ=WEEKLY;INTERVAL=4;BYDAY=MO,WE;WKST=SU',
      'FREQ=MONTHLY;BYDAY=2TU',
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20270301',
      'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=1000',
    ])
      expect(repeatProblem(rule)).toBeUndefined();
  });

  it('refuses parts slow enough to stall the hub, a part given twice, and counts too long to follow', () => {
    for (const rule of [
      'RSCALE=CHINESE;FREQ=YEARLY;SKIP=FORWARD',
      'FREQ=YEARLY;BYWEEKNO=1,2,3',
      'FREQ=YEARLY;BYYEARDAY=1',
      'FREQ=DAILY;FREQ=MINUTELY',
      'FREQ=DAILY;COUNT=1001',
      `FREQ=MONTHLY;BYDAY=${Array(8).fill('MO').join()}`,
      'FREQ=DAILY;constructor=1',
      'INTERVAL=2',
      'FREQ=DAILY;',
      'FREQ=DAILY=1',
    ])
      expect(repeatProblem(rule)).toBeTypeOf('string');
  });
});

describe('CalendarEventInput', () => {
  it('needs a one-line title, and fills in empty notes', () => {
    expect(CalendarEventInput.parse({ title: ' Focus ', when: timed })).toMatchObject({ title: 'Focus', notes: '' });
    expect(CalendarEventInput.safeParse({ title: 'a\nb', when: timed }).success).toBe(false);
  });
});
